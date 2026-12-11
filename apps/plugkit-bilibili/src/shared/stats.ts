import { rollStats, todayStr, type BiliStats } from './types';

export const STATS_KEY = 'plugkit:bili:stats';
export const RECORD_STATS = 'bili/recordStats';
export const RESET_STATS = 'bili/resetStats';

export interface StatsDelta {
  at: number;
  pcdn?: number;
  p2pBytes?: number;
  p2pCalls?: number;
  adRemoved?: number;
}

export interface StatsBatch {
  id: string;
  deltas: StatsDelta[];
}

export type StoredStats = BiliStats & { recentBatchIds?: string[] };

export function mergeStats(current: StoredStats, deltas: StatsDelta[]): StoredStats {
  const stats = rollStats(current);
  for (const { at, pcdn = 0, p2pBytes = 0, p2pCalls = 0, adRemoved = 0 } of deltas) {
    if (at <= (stats.lastResetAt ?? 0)) continue;
    stats.totalPcdn += pcdn;
    stats.totalP2pBytes += p2pBytes;
    stats.totalP2pCalls += p2pCalls;
    stats.totalAdRemoved += adRemoved;
    if (p2pCalls) stats.lastP2pBlock = Math.max(stats.lastP2pBlock ?? 0, at);

    const date = todayStr(new Date(at));
    if (date === stats.today) {
      stats.todayPcdn += pcdn;
      stats.todayP2pBytes += p2pBytes;
      stats.todayP2pCalls += p2pCalls;
      stats.todayAdRemoved += adRemoved;
    } else {
      const daily = stats.daily.find((day) => day.date === date);
      if (daily) {
        daily.pcdn += pcdn;
        daily.p2pBytes += p2pBytes;
        daily.adRemoved += adRemoved;
      } else {
        stats.daily.push({ date, pcdn, p2pBytes, adRemoved });
      }
    }
  }
  stats.daily.sort((first, second) => first.date.localeCompare(second.date));
  return { ...rollStats(stats), recentBatchIds: current.recentBatchIds };
}
