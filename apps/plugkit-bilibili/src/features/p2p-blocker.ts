import type { ContentScriptContext } from 'wxt/utils/content-script-context';
import { bumpDelta, flushStats } from './stats-bus';
import { settingsStore } from './util';

export function startP2pBlocker(ctx: ContentScriptContext): void {
  let block: boolean | undefined;
  const sync = () => window.postMessage({ __plugkitP2pConfig: true, block }, location.origin);
  const unwatch = settingsStore.watch((settings) => {
    block = settings.masterOn && settings.blockP2p;
    sync();
  });
  void settingsStore.get().then((settings) => {
    if (ctx.isInvalid) return;
    block ??= settings.masterOn && settings.blockP2p;
    sync();
  }).catch(console.warn);

  ctx.addEventListener(window, 'message', (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (data?.__plugkitP2pReady === true && block !== undefined) sync();
    if (data?.__plugkitP2pStats !== true || !Array.isArray(data.deltas) || data.deltas.length > 10) return;
    for (const delta of data.deltas) {
      if (!delta || !Number.isSafeInteger(delta.at) || Date.now() - delta.at > 30_000 ||
          delta.at > Date.now() || !Number.isSafeInteger(delta.p2pBytes) || delta.p2pBytes < 0 ||
          !Number.isSafeInteger(delta.p2pCalls) || delta.p2pCalls < 1) continue;
      bumpDelta({ p2pBytes: delta.p2pBytes, p2pCalls: delta.p2pCalls }, delta.at);
    }
    void flushStats();
  });
  ctx.onInvalidated(unwatch);
}
