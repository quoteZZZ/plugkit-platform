import { createLogger, sendMessage } from '@plugkit/core';
import { RECORD_STATS, type StatsBatch, type StatsDelta } from '../shared/stats';

const BUS_KEY = '__plugkitBiliStats';
const logger = createLogger('bili-stats', 'warn');

interface Bus {
  deltas: Map<number, StatsDelta>;
  pending?: StatsBatch;
  sending?: Promise<void>;
}

function bus(): Bus {
  const page = window as unknown as Record<string, Bus | undefined>;
  return page[BUS_KEY] ??= { deltas: new Map() };
}

export function bumpDelta(patch: Omit<StatsDelta, 'at'>, at = Date.now()): void {
  const { deltas } = bus();
  const delta = deltas.get(at) ?? { at };
  if (patch.adRemoved) delta.adRemoved = (delta.adRemoved ?? 0) + patch.adRemoved;
  if (patch.p2pBytes) delta.p2pBytes = (delta.p2pBytes ?? 0) + patch.p2pBytes;
  if (patch.p2pCalls) delta.p2pCalls = (delta.p2pCalls ?? 0) + patch.p2pCalls;
  deltas.set(at, delta);
}

export async function flushStats(): Promise<void> {
  const state = bus();
  if (state.sending) return state.sending;
  state.sending = (async () => {
    while (state.pending || state.deltas.size > 0) {
      if (!state.pending) {
        state.pending = { id: crypto.randomUUID(), deltas: [...state.deltas.values()] };
        state.deltas.clear();
      }
      const result = await sendMessage<StatsBatch, { ok: boolean }>(RECORD_STATS, state.pending);
      if (!result?.ok) throw new Error('后台未确认统计写入');
      state.pending = undefined;
    }
  })().catch((err) => { logger.warn('统计发送失败，将重试', err); });
  try {
    await state.sending;
  } finally {
    state.sending = undefined;
  }
}

export function startStatsFlusher(intervalMs = 5000): () => void {
  const timer = window.setInterval(() => void flushStats(), intervalMs);
  const onHide = () => void flushStats();
  window.addEventListener('pagehide', onHide);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener('pagehide', onHide);
    onHide();
  };
}
