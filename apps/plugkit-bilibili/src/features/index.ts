import type { ContentScriptContext } from 'wxt/utils/content-script-context';
import { settingsStore } from './util';
import { startAdClean } from './ad-clean';
import { startPlayerEnhance } from './player-enhance';
import { startDanmaku } from './danmaku';
import { startPreciseStats } from './precise-stats';
import { startNightMode } from './night-mode';
import { startDownloadTools } from './download';
import { startStatsFlusher } from './stats-bus';

export function loadFeatures(ctx: ContentScriptContext): void {
  const stopStats = startStatsFlusher();
  const active = new Map<string, { key: string; stop: () => void }>();
  let settings: Awaited<ReturnType<typeof settingsStore.get>> | undefined;

  function sync(name: string, key: string | false, start: () => () => void) {
    const feature = active.get(name);
    if (feature?.key === key) return;
    feature?.stop();
    active.delete(name);
    if (key !== false) active.set(name, { key, stop: start() });
  }

  function reconcile() {
    if (ctx.isInvalid || !settings) return;
    const current = settings;
    const route = location.pathname + location.search;
    const video = /^\/video\//.test(route);
    const player = video || /^\/bangumi\/play\//.test(route);
    sync('ads', current.adClean && 'on', startAdClean);
    sync('night', `${current.nightMode}:${current.nightModeHotkey}`, () => startNightMode(current));
    sync('player', player && current.playerEnhance &&
      `${route}:${current.customSpeed}:${current.autoWidescreen}:${current.rememberProgress}`,
    () => startPlayerEnhance(current));
    sync('danmaku', player && current.danmaku &&
      `${route}:${current.danmakuOpacity}:${current.danmakuHotkey}`, () => startDanmaku(current));
    sync('precise', video && current.preciseStats && route, startPreciseStats);
    sync('download', video && (current.coverDownload || current.videoDownload || current.danmakuExport) &&
      `${route}:${current.coverDownload}:${current.videoDownload}:${current.danmakuExport}`,
    () => startDownloadTools(current));
  }

  const unwatch = settingsStore.watch((next) => {
    settings = next;
    reconcile();
  });
  void settingsStore.get().then((initial) => {
    settings ??= initial;
    reconcile();
  }).catch((error) => console.warn('[PlugKit] 无法读取页面功能设置', error));
  ctx.addEventListener(window, 'wxt:locationchange', reconcile);
  ctx.onInvalidated(() => {
    unwatch();
    for (const { stop } of active.values()) stop();
    active.clear();
    stopStats();
  });
}
