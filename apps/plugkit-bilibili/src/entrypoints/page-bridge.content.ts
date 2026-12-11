// MAIN world 页面桥（单向：上行）。
//
// 为什么需要它：扩展的 content script 跑在 isolated world，与页面脚本的 JS 全局对象隔离，
// `window.__INITIAL_STATE__` 在 content script 里恒为 undefined。
// 旧代码直接读它，导致下载（cid/标题）、UP 属地、精确统计三条功能长期拿不到数据。
//
// 约束：MAIN world 没有 chrome.* API，本文件不得 import 任何扩展侧模块。
import { defineContentScript } from 'wxt/utils/define-content-script';

const META_TAG = '__plugkitBiliMeta';

function hookLiveUpload(): void {
  const proto = window.RTCDataChannel?.prototype;
  if (!proto || typeof proto.send !== 'function') return;
  const send = proto.send;
  const encoder = new TextEncoder();
  let block = true;
  let deltas: Array<{ at: number; p2pBytes: number; p2pCalls: number }> = [];
  const flush = () => {
    if (!deltas.length) return;
    window.postMessage({ __plugkitP2pStats: true, deltas }, location.origin);
    deltas = [];
  };
  const hook: typeof send = function (this: RTCDataChannel, data: string | Blob | ArrayBuffer | ArrayBufferView) {
    if (!block || this.readyState !== 'open') return send.call(this, data as never);
    const at = Date.now();
    let delta = deltas.at(-1);
    if (!delta || at - delta.at >= 1000) {
      if (deltas.length >= 5) flush();
      delta = { at, p2pBytes: 0, p2pCalls: 0 };
      deltas.push(delta);
    }
    delta.p2pCalls += 1;
    delta.p2pBytes += typeof data === 'string' ? encoder.encode(data).byteLength :
      data instanceof Blob ? data.size : data.byteLength;
  };
  proto.send = hook;
  const onConfig = (event: MessageEvent) => {
    if (event.source !== window || event.data?.__plugkitP2pConfig !== true ||
        typeof event.data.block !== 'boolean') return;
    block = event.data.block;
    if (!block) flush();
  };
  const onVisibility = () => { if (document.hidden) flush(); };
  window.addEventListener('message', onConfig);
  document.addEventListener('visibilitychange', onVisibility);
  const timer = window.setInterval(flush, 5000);
  window.addEventListener('pagehide', (event) => {
    flush();
    if (event.persisted) return;
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('message', onConfig);
    if (proto.send === hook) proto.send = send;
  });
  window.postMessage({ __plugkitP2pReady: true }, location.origin);
}

/** 稳态轮询间隔：SPA 换视频时靠它发现变化 */
const POLL_MS = 500;
/** 启动阶段快速探测：页面脚本执行后 __INITIAL_STATE__ 才出现，前 2 秒用高频才能赶上首屏 */
const FAST_POLL_MS = 100;
const FAST_TICKS = 20;

export default defineContentScript({
  matches: ['*://*.bilibili.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    if (location.hostname === 'live.bilibili.com') {
      hookLiveUpload();
      return;
    }
    let lastSig = '';

    const read = (): Record<string, unknown> | null => {
      const w = window as unknown as Record<string, any>;
      const state = w.__INITIAL_STATE__ ?? w.__NEXT_DATA__;
      const vd = state?.videoData;
      if (!vd?.bvid && !vd?.cid) return null;
      const page = Number(new URLSearchParams(location.search).get('p'));
      const part = Number.isSafeInteger(page) && page > 0 ? page : 1;
      return {
        part,
        bvid: vd.bvid,
        cid: vd.pages?.[part - 1]?.cid ?? (part === 1 ? vd.cid : undefined),
        title: vd.title,
        pic: vd.pic,
        stat: vd.stat,
      };
    };

    const push = (): void => {
      const data = read();
      if (!data) return;
      const sig = JSON.stringify(data);
      if (sig === lastSig) return; // 内容未变不重复发送
      lastSig = sig;
      window.postMessage({ [META_TAG]: true, data }, location.origin);
    };

    // 启动阶段高频探测（首屏数据一出现就能推），之后回到稳态低频
    let ticks = 0;
    let timer: number;
    const tick = (): void => {
      push();
      ticks += 1;
      timer = window.setTimeout(tick, ticks < FAST_TICKS ? FAST_POLL_MS : POLL_MS);
    };
    const onRequest = (event: MessageEvent) => {
      if (event.source !== window || event.data?.__plugkitBiliMetaRequest !== true) return;
      lastSig = '';
      push();
    };
    window.addEventListener('message', onRequest);
    window.addEventListener('pagehide', (event) => {
      if (event.persisted) return;
      clearTimeout(timer);
      window.removeEventListener('message', onRequest);
    });
    tick();
  },
});
