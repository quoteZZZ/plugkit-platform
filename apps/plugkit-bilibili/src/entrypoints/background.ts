// 后台 Service Worker：规则集应用 + 自动签到 + webRequest 观察计数
// 架构说明（纯 storage 驱动）：
//  - popup/options/content 直读直写 chrome.storage.local，本后台通过 storage.onChanged 感知设置变更；
//  - PCDN 拦截由浏览器内核 DNR 完成（rules_base 静态规则默认启用，即使后台休眠也生效）；
//  - 本后台保留：DNR 规则集/白名单应用、每日自动签到(alarms)、webRequest 计数落库、跨插件日志桥。
import { defineBackground } from 'wxt/utils/define-background';
import {
  clearLogs,
  createLogger,
  getLogs,
  onExternalMessage,
  onMessage,
  PLUGKIT_CLEAR_LOGS_CHANNEL,
  PLUGKIT_STATUS_CHANNEL,
} from '@plugkit/core';
import { BiliSettings, DEFAULT_STATS, todayStr } from '../shared/types';
import { SETTINGS_KEY, UPDATE_SETTINGS, settingsStore } from '../shared/settings';
import { matchesPcdn, normalizeDomains, REQUEST_TYPES, WEB_REQUEST_FILTER } from '../shared/rules';
import { mergeStats, RECORD_STATS, RESET_STATS, STATS_KEY, type StatsBatch, type StatsDelta, type StoredStats } from '../shared/stats';

/** 内部消息通道：content 请求后台用 chrome.downloads 落盘 */
const DOWNLOAD_CHANNEL = 'bili/download';

const ALLOW_RULE_ID = 10000;
const REFERER_RULE_ID = 10001;
const LEGACY_REFERER_RULE_ID = 9100;
const STATS_RETRY_ALARM = 'plugkit-bili-stats-retry';
const RETRY_STATS_KEY = 'plugkit:bili:stats-retry';
const MEDIA_DOMAINS = ['bilivideo.com', 'bilivideo.cn'];

export default defineBackground(() => {
  const logger = createLogger('bili-bg');
  const withDomains = (settings: BiliSettings) => ({
    ...settings,
    pcdnAllowlist: normalizeDomains(settings.pcdnAllowlist ?? []),
  });
  let requestSettings = settingsStore.get().then(withDomains);
  let statsQueue: Promise<unknown> = Promise.resolve();
  let settingsQueue: Promise<unknown> = Promise.resolve();
  let rulesQueue: Promise<unknown> = Promise.resolve();
  let requests: StatsDelta[] = [];
  let flushing = false;
  let recovery: StatsBatch | undefined;
  let journaled = false;
  const restoreRecovery = chrome.storage.session?.get(RETRY_STATS_KEY).then((result) => {
    recovery = result[RETRY_STATS_KEY] as StatsBatch | undefined;
    journaled = Boolean(recovery);
  }).catch((err) => recordError('恢复统计', err));

  // 后台自诊断：最近捕获的错误（最多 5 条），写入 storage 供 UI 显示
  const bgErrors: string[] = [];
  function recordError(tag: string, e: unknown): void {
    const msg = `${tag}: ${String(e ?? 'unknown')}`;
    bgErrors.push(msg);
    if (bgErrors.length > 5) bgErrors.shift();
    logger.error(msg);
  }

  /** 安全注册事件监听器：单个注册抛错不拖垮整个后台 */
  function safeRegister(tag: string, fn: () => void): void {
    try {
      fn();
    } catch (e) {
      recordError(`注册失败(${tag})`, e);
    }
  }

  function updateStats(update: (stats: StoredStats) => StoredStats): Promise<void> {
    const job = statsQueue.then(async () => {
      const raw = await chrome.storage.local.get(STATS_KEY);
      const current: StoredStats = { ...DEFAULT_STATS, ...raw[STATS_KEY] };
      const next = update(current);
      if (next !== current) await chrome.storage.local.set({ [STATS_KEY]: next });
    });
    statsQueue = job.catch(() => {});
    return job;
  }

  function recordBatch({ id, deltas }: StatsBatch): Promise<void> {
    return updateStats((stats) => {
      if (stats.recentBatchIds?.includes(id)) return stats;
      return { ...mergeStats(stats, deltas), recentBatchIds: [...(stats.recentBatchIds ?? []).slice(-127), id] };
    });
  }

  async function flushRequests(): Promise<void> {
    if (flushing) return;
    flushing = true;
    try {
      await restoreRecovery;
      while (recovery || requests.length > 0) {
        if (!recovery) {
          recovery = { id: crypto.randomUUID(), deltas: requests };
          requests = [];
        }
        await recordBatch(recovery);
        recovery = undefined;
      }
      if (journaled) {
        await chrome.storage.session?.remove(RETRY_STATS_KEY);
        journaled = false;
      }
    } catch (err) {
      recordError('统计写入', err);
      try {
        await chrome.alarms.create(STATS_RETRY_ALARM, { delayInMinutes: 0.5 });
      } catch (alarmError) {
        recordError('统计重试', alarmError);
      }
      if (recovery && chrome.storage.session) {
        try {
          await chrome.storage.session.set({ [RETRY_STATS_KEY]: recovery });
          journaled = true;
        } catch (journalError) {
          recordError('备份统计', journalError);
        }
      }
      return;
    } finally {
      flushing = false;
    }
    if (requests.length) void flushRequests();
  }

  function applyRulesets(): Promise<unknown> {
    const job = rulesQueue.then(async () => {
      const settings = withDomains(await settingsStore.get());
      const want = settings.masterOn
        ? settings.aggressive ? ['rules_base', 'rules_aggressive'] : ['rules_base']
        : [];
      const dnr = chrome.declarativeNetRequest;
      const current = await dnr.getEnabledRulesets();
      const enableRulesetIds = want.filter((id) => !current.includes(id));
      const disableRulesetIds = current.filter((id) => !want.includes(id));
      const existing = await dnr.getDynamicRules();
      const removeRuleIds = existing.filter(({ action, id, priority }) =>
        id === ALLOW_RULE_ID || id === REFERER_RULE_ID ||
        (id >= 9000 && priority === 100 && action.type === 'allow') ||
        (id === LEGACY_REFERER_RULE_ID && action.type === 'modifyHeaders'),
      ).map(({ id }) => id);
      const addRules: chrome.declarativeNetRequest.Rule[] = [];
      if (settings.masterOn && settings.pcdnAllowlist.length > 0) {
        addRules.push({
          id: ALLOW_RULE_ID,
          priority: 100,
          action: { type: 'allow' as chrome.declarativeNetRequest.RuleActionType },
          condition: {
            requestDomains: settings.pcdnAllowlist,
            resourceTypes: [...REQUEST_TYPES] as chrome.declarativeNetRequest.ResourceType[],
          },
        });
      }
      if (settings.videoDownload) {
        addRules.push({
          id: REFERER_RULE_ID,
          priority: 110,
          action: {
            type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
            requestHeaders: [
              { header: 'referer', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: 'https://www.bilibili.com/' },
              { header: 'origin', operation: 'set' as chrome.declarativeNetRequest.HeaderOperation, value: 'https://www.bilibili.com' },
            ],
          },
          condition: {
            requestDomains: MEDIA_DOMAINS,
            resourceTypes: ['media', 'xmlhttprequest', 'other'] as chrome.declarativeNetRequest.ResourceType[],
          },
        });
      }
      const owned = existing.filter(({ id }) => removeRuleIds.includes(id));
      if (JSON.stringify(owned) !== JSON.stringify(addRules) && (removeRuleIds.length || addRules.length)) {
        await dnr.updateDynamicRules({ removeRuleIds, addRules });
      }
      if (enableRulesetIds.length || disableRulesetIds.length) {
        await dnr.updateEnabledRulesets({ enableRulesetIds, disableRulesetIds });
      }
    });
    rulesQueue = job.catch((err) => recordError('同步规则', err));
    return job;
  }

  /** 每日签到（保守版：仅签到接口，不动投币/分享） */
  async function doCheckin(): Promise<{ ok: boolean; msg: string }> {
    try {
      const res = await fetch('https://api.bilibili.com/x/sign/doSign', {
        credentials: 'include',
      });
      const json = (await res.json()) as { code: number; message?: string; data?: { text?: string } };
      if (json.code === 0) return { ok: true, msg: json.data?.text ?? '签到成功' };
      if (json.code === -101) return { ok: false, msg: '未登录 B 站，签到失败' };
      if (json.code === -111) return { ok: false, msg: '签到过于频繁或需刷新登录态' };
      return { ok: false, msg: json.message ?? `签到失败(code=${json.code})` };
    } catch (e) {
      return { ok: false, msg: `网络错误: ${String(e)}` };
    }
  }

  void restoreRecovery?.then(() => { if (recovery) void flushRequests(); });

  // —— 初始化 ——
  void (async () => {
    try {
      await applyRulesets();
      // 每日签到定时器（首次安装即创建，每天整点触发一次）
      const alarmName = 'plugkit-bili-checkin';
      const existed = await chrome.alarms.get(alarmName).catch(() => undefined);
      if (!existed) {
        await chrome.alarms.create(alarmName, { periodInMinutes: 24 * 60 }).catch(() => {});
      }
      logger.info('Bilibili 管理已初始化');
      // 心跳：记录后台启动状态，供 popup 诊断显示
      await chrome.storage.local
        .set({ 'plugkit:bili:heartbeat': { ts: Date.now(), ok: true } })
        .catch(() => {});
    } catch (e) {
      recordError('初始化', e);
      await chrome.storage.local
        .set({ 'plugkit:bili:heartbeat': { ts: Date.now(), ok: false, err: String(e) } })
        .catch(() => {});
    }
  })();

  safeRegister('settingsWatch', () => {
    let previous = requestSettings;
    settingsStore.watch((settings) => {
      const next = withDomains(settings);
      requestSettings = Promise.resolve(next);
      void previous.then((old) => {
        if (old.masterOn !== next.masterOn || old.aggressive !== next.aggressive ||
            old.videoDownload !== next.videoDownload ||
            old.pcdnAllowlist.join(',') !== next.pcdnAllowlist.join(',')) {
          void applyRulesets().catch(() => {});
        }
      }, () => { void applyRulesets().catch(() => {}); });
      previous = requestSettings;
    });
  });

  safeRegister('webRequest', () => {
    chrome.webRequest.onBeforeRequest.addListener(({ url, timeStamp }) => {
      void requestSettings.then((settings) => {
        if (settings.masterOn && matchesPcdn(url, settings.aggressive, settings.pcdnAllowlist)) {
          requests.push({ at: timeStamp, pcdn: 1 });
          void flushRequests();
        }
      }).catch((err) => recordError('读取拦截设置', err));
    }, { ...WEB_REQUEST_FILTER, types: WEB_REQUEST_FILTER.types as chrome.webRequest.ResourceType[] });
  });

  onMessage<Partial<BiliSettings> | null, { ok: boolean }>(UPDATE_SETTINGS, async (patch) => {
    if (patch !== null && (!patch || typeof patch !== 'object' || Array.isArray(patch))) return { ok: false };
    const job = settingsQueue.then(async () => {
      if (patch === null) await chrome.storage.local.remove(SETTINGS_KEY);
      else await settingsStore.set(patch);
    });
    settingsQueue = job.catch((error) => recordError('保存设置', error));
    try {
      await job;
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  onMessage<StatsBatch, { ok: boolean }>(RECORD_STATS, async ({ id, deltas }) => {
    try {
      await recordBatch({ id, deltas });
      return { ok: true };
    } catch (err) {
      recordError('记录页面统计', err);
      return { ok: false };
    }
  });

  onMessage<void, { ok: boolean }>(RESET_STATS, async () => {
    const lastResetAt = Date.now();
    try {
      await updateStats(() => ({ ...DEFAULT_STATS, today: todayStr(), lastResetAt }));
      return { ok: true };
    } catch (err) {
      recordError('清零统计', err);
      return { ok: false };
    }
  });

  // —— alarms：每日自动签到 ——
  safeRegister('alarms', () => {
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === STATS_RETRY_ALARM) void flushRequests();
      if (alarm.name === 'plugkit-bili-checkin') {
        void settingsStore.get().then((s) => {
          if (s.autoCheckin) {
            void doCheckin().then((r) => logger.info('自动签到:', r.msg));
          }
        });
      }
    });
  });

  // —— 下载桥：content 把直链交过来，由下载管理器落盘（不占页面内存）——
  safeRegister('downloadBridge', () => {
    onMessage<{ url: string; filename: string }, { ok: boolean; err?: string }>(
      DOWNLOAD_CHANNEL,
      async (req) => {
        try {
          if (!req?.url) return { ok: false, err: '缺少下载地址' };
          const id = await chrome.downloads.download({
            url: req.url,
            filename: req.filename || 'bilibili.mp4',
            saveAs: false,
            conflictAction: 'uniquify',
          });
          if (typeof id !== 'number') return { ok: false, err: '下载器未返回任务 id' };
          logger.info('已加入下载', req.filename);
          return { ok: true };
        } catch (e) {
          recordError('下载', e);
          return { ok: false, err: String(e) };
        }
      },
    );
  });

  // —— 跨插件状态桥：供 plugkit-manager 拉取本插件日志（保留跨插件消息，管理平台依赖）——
  safeRegister('externalStatus', () => {
    onExternalMessage(PLUGKIT_STATUS_CHANNEL, async () => {
      try {
        const logs = await getLogs();
        return {
          pluginId: 'bilibili',
          version: chrome.runtime.getManifest().version,
          logs,
        };
      } catch (e) {
        recordError('externalStatus', e);
        return { ok: false, reason: 'failed' };
      }
    });
  });

  safeRegister('externalClearLogs', () => {
    onExternalMessage(PLUGKIT_CLEAR_LOGS_CHANNEL, async () => {
      try {
        await clearLogs();
        return { ok: true };
      } catch (e) {
        recordError('externalClearLogs', e);
        return { ok: false, reason: 'failed' };
      }
    });
  });
});
