import { matchHotkey } from '@plugkit/core';
import type { BiliSettings } from '../shared/types';
import { ignoreHotkey } from './util';

const DM_WRAP_SELECTOR = '.bpx-player-dm-wrap, .bpx-player-dm-wrap-container';
const DM_TOGGLE_SELECTOR = '.bpx-player-ctrl-danmaku, .bpx-player-ctrl-btn-danmaku';
const HIDDEN_CLASS = 'plugkit-danmaku-hidden';

export function startDanmaku(settings: BiliSettings): () => void {
  const style = document.createElement('style');
  style.id = 'plugkit-danmaku-style';
  style.textContent = `${DM_WRAP_SELECTOR} { opacity: ${settings.danmakuOpacity / 100} !important; }
    .${HIDDEN_CLASS} { display: none !important; }`;
  document.head.append(style);

  const onKey = (event: KeyboardEvent) => {
    if (ignoreHotkey(event) || !matchHotkey(event, settings.danmakuHotkey)) return;
    const button = document.querySelector<HTMLElement>(DM_TOGGLE_SELECTOR);
    const containers = document.querySelectorAll(DM_WRAP_SELECTOR);
    if (!button && !containers.length) return;
    event.preventDefault();
    if (button) button.click();
    else for (const container of containers) container.classList.toggle(HIDDEN_CLASS);
  };
  document.addEventListener('keydown', onKey);
  return () => {
    document.removeEventListener('keydown', onKey);
    style.remove();
    for (const container of document.querySelectorAll(`.${HIDDEN_CLASS}`)) {
      container.classList.remove(HIDDEN_CLASS);
    }
  };
}
