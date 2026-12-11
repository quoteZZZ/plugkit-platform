// feature: 精确数据展示——把播放页模糊统计（如"1.2万播放"）替换为精确值
// 数据来源：window.__INITIAL_STATE__.videoData.stat
// 实现：限定在播放页统计区域内按关键词匹配文本节点，仅替换数字段，不破坏 DOM 结构。
//
// 性能要点（旧版为真实卡顿源）：
//  - MutationObserver 回调做了 300ms 合并，否则播放页每次 DOM 变动都会全量 TreeWalker 扫一遍；
//  - 已是目标值的节点直接跳过，避免同一节点被反复替换；
//  - 开关关闭后能重新打开（旧版只 disconnect，再打开设置也无监听）。
import { getCachedMeta } from '../shared/meta';

const FMT = /[\d,.]+\s*(万|亿)?/;

const RULES: { key: string; get: (s: Record<string, number>) => number | undefined }[] = [
  { key: '播放', get: (s) => s.view },
  { key: '弹幕', get: (s) => s.danmaku },
  { key: '点赞', get: (s) => s.like },
  { key: '投币', get: (s) => s.coin },
  { key: '收藏', get: (s) => s.favorite },
  { key: '转发', get: (s) => s.share },
];

/** 播放页统计区域（新老播放器 class 兼容） */
const AREA_SELECTOR = '.video-info-detail, .video-toolbar, .video-toolbar-left';

/** DOM 变更合并窗口：远大于播放页的变动频率，又能保证点赞后数字及时刷新 */
const THROTTLE_MS = 300;

/** 统计数字来自桥接缓存：content script 读不到页面主世界的 __INITIAL_STATE__ */
function readStat(): Record<string, number> {
  return getCachedMeta()?.stat ?? {};
}

function fmtExact(n: number): string {
  return n.toLocaleString('zh-CN');
}

/** 替换单个文本节点：父元素含统计关键词、文本含数字段时替换 */
function preciseTextNode(node: Text, stat: Record<string, number>): string | undefined {
  const text = node.nodeValue ?? '';
  if (!FMT.test(text)) return;
  const parent = node.parentElement;
  if (!parent) return;
  // 仅处理短文本（统计标签/数字），避免误伤长段落
  const ptext = parent.textContent ?? '';
  if (ptext.length === 0 || ptext.length > 40) return;
  const rule = RULES.find((r) => ptext.includes(r.key));
  if (!rule) return;
  const exact = rule.get(stat);
  if (typeof exact !== 'number' || !Number.isFinite(exact) || exact < 0) return;
  // 已是精确值：不重复改写（点过赞后数字变了会自然不相等，从而重新替换）
  if (text.trim() === fmtExact(exact)) return;
  const next = text.replace(FMT, fmtExact(exact));
  if (next === text) return;
  return next;
}

export function startPreciseStats(): () => void {
  const changes = new Map<Text, { original: string; written: string }>();
  let timer: number | undefined;
  let retries = 0;

  function apply() {
    timer = undefined;
    const stat = readStat();
    if (Object.keys(stat).length === 0) {
      if (retries++ < 8) schedule();
      return;
    }
    for (const node of changes.keys()) {
      if (!node.isConnected) changes.delete(node);
    }
    for (const area of document.querySelectorAll(AREA_SELECTOR)) {
      const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
      let node: Text | null;
      while ((node = walker.nextNode() as Text | null)) {
        const before = node.data;
        const after = preciseTextNode(node, stat);
        if (after === undefined) continue;
        const previous = changes.get(node);
        changes.set(node, { original: previous?.written === before ? previous.original : before, written: after });
        node.data = after;
      }
    }
  }

  function schedule() {
    timer ??= window.setTimeout(apply, THROTTLE_MS);
  }

  const observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, characterData: true, subtree: true });
  apply();
  return () => {
    observer.disconnect();
    window.clearTimeout(timer);
    for (const [node, { original, written }] of changes) {
      if (node.isConnected && node.data === written) node.data = original;
    }
  };
}
