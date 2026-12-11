import {
  PLUGKIT_CLEAR_LOGS_CHANNEL,
  PLUGKIT_STATUS_CHANNEL,
  sendToExtension,
  clearLogs,
  getLogs,
  type LogEntry,
} from '@plugkit/core';

type Reply = { ok?: boolean; reason?: string; logs?: unknown };

async function request(extensionId: string, channel: string, timeoutMs = 3000): Promise<Reply> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      sendToExtension<undefined, Reply>(extensionId, channel, undefined),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('等待插件响应超时。')), timeoutMs);
      }),
    ]).catch((error: Error) => {
      if (error.message === '等待插件响应超时。') throw error;
      throw new Error('无法连接此插件，请确认它已启用并支持日志协议。');
    });
    if (!response || typeof response !== 'object') throw new Error('插件未确认此次操作。');
    if (response.ok === false) {
      if (response.reason === 'unauthorized') {
        throw new Error('请在此插件的设置中授权当前管理器 ID。');
      }
      throw new Error('此插件的日志操作失败，请重试。');
    }
    return response;
  } finally {
    clearTimeout(timer);
  }
}

function isLogEntry(value: unknown): value is LogEntry {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<LogEntry>;
  return typeof entry.ts === 'number' && Number.isFinite(entry.ts) &&
    ['debug', 'info', 'warn', 'error'].includes(entry.level ?? '') &&
    typeof entry.ns === 'string' && typeof entry.msg === 'string';
}

export async function fetchLogs(extensionId: string, selfId: string): Promise<LogEntry[]> {
  if (extensionId === selfId) return getLogs();
  const { logs } = await request(extensionId, PLUGKIT_STATUS_CHANNEL);
  if (!Array.isArray(logs) || !logs.every(isLogEntry)) throw new Error('插件返回了无效日志。');
  return logs;
}

export async function clearLogsFor(extensionId: string, selfId: string): Promise<void> {
  if (extensionId === selfId) return clearLogs();
  const { ok } = await request(extensionId, PLUGKIT_CLEAR_LOGS_CHANNEL);
  if (ok !== true) throw new Error('插件未确认清空日志。');
}
