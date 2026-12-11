import type { BiliSettings } from '../shared/types';
import { waitFor } from './util';
import { videoPart } from '../shared/meta';

const PROGRESS_KEY = 'plugkit:bili-progress';
const VIDEO_SELECTOR = '#bilibili-player video, .bpx-player-container video, video';
const WIDE_SELECTOR = '.bpx-player-ctrl-wide, .bpx-player-ctrl-btn-wide, .wide-screen';

const lastMedia = new WeakMap<HTMLVideoElement, { key: string; source: string }>();

export function startPlayerEnhance(settings: BiliSettings): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  const part = videoPart();
  const videoId = location.pathname.match(/^\/video\/(BV\w+|av\d+)/)?.[1];
  const key = videoId && part === 1 ? videoId : `${videoId ?? location.pathname}:${part}`;
  const storageKey = `${PROGRESS_KEY}:${key}`;
  const rates = new Map<HTMLVideoElement, number>();
  let currentVideo: HTMLVideoElement | null = null;
  let lastSavedAt = 0;

  function restoreRate(video: HTMLVideoElement) {
    const rate = rates.get(video);
    if (rate !== undefined && video.playbackRate === settings.customSpeed) video.playbackRate = rate;
    rates.delete(video);
  }

  function onTimeUpdate(event: Event) {
    const video = event.target;
    if (!settings.rememberProgress || video !== currentVideo || !(video instanceof HTMLVideoElement)) return;
    if (Date.now() - lastSavedAt < 5000 || !Number.isFinite(video.duration) ||
        video.currentTime < 10 || video.currentTime > video.duration - 10) return;
    lastSavedAt = Date.now();
    void chrome.storage.local.set({ [storageKey]: Math.floor(video.currentTime) }).catch(console.warn);
  }

  function bind(video: HTMLVideoElement) {
    if (signal.aborted || video === currentVideo) return;
    const previous = lastMedia.get(video);
    if (previous && previous.key !== key && previous.source === video.currentSrc) return;
    if (currentVideo) restoreRate(currentVideo);
    currentVideo = video;
    lastMedia.set(video, { key, source: video.currentSrc });
    if (settings.customSpeed > 0 && settings.customSpeed !== 1) {
      rates.set(video, video.playbackRate);
      try {
        video.playbackRate = settings.customSpeed;
      } catch {
        rates.delete(video);
      }
    }
    if (!settings.rememberProgress) return;
    const source = video.currentSrc;
    void chrome.storage.local.get([storageKey, PROGRESS_KEY]).then((raw) => {
      if (signal.aborted || currentVideo !== video || video.currentSrc !== source) return;
      const saved = raw[storageKey] ?? raw[PROGRESS_KEY]?.[key];
      if (typeof saved === 'number' && saved >= 30 && video.currentTime < 10 &&
          Number.isFinite(video.duration) && saved < video.duration - 60) {
        video.currentTime = saved;
      }
    }).catch(console.warn);
  }

  document.addEventListener('loadedmetadata', (event) => {
    const video = event.target;
    if (!(video instanceof HTMLVideoElement) || !video.matches(VIDEO_SELECTOR)) return;
    if (currentVideo === video) {
      restoreRate(video);
      currentVideo = null;
    }
    lastMedia.delete(video);
    bind(video);
  }, { capture: true, signal });
  document.addEventListener('timeupdate', onTimeUpdate, { capture: true, signal });
  void waitFor<HTMLVideoElement>(VIDEO_SELECTOR, 10_000, signal).then((video) => {
    if (video && video.readyState >= 1) bind(video);
  });
  if (settings.autoWidescreen) {
    void waitFor<HTMLElement>(WIDE_SELECTOR, 6000, signal).then((button) => {
      if (button && !signal.aborted && !button.classList.contains('active') &&
          !button.closest('[data-screen="wide"], [data-screen="full"]')) button.click();
    });
  }

  return () => {
    controller.abort();
    if (currentVideo) restoreRate(currentVideo);
  };
}
