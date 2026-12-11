import React from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import { OptionsPage, Field, Toggle, Card, Button, ManagerAccess } from '@plugkit/core/ui';
import type { LogEntry, LogLevel } from '@plugkit/core';
import { LogPanel } from '../../components/LogPanel';
import { settingsStore, type HubSettings } from '../../shared/types';
import { fetchLogs, clearLogsFor } from '../../shared/hub';
import { discoverPlugins, type ManagedPlugin } from '../../shared/discover';

function PluginLogs({ target, selfId, settings, onMinLevel }: {
  target: ManagedPlugin;
  selfId: string;
  settings: HubSettings;
  onMinLevel: (level: LogLevel) => void;
}) {
  const [logs, setLogs] = React.useState<LogEntry[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [feedback, setFeedback] = React.useState<{ text: string; error: boolean; source: 'read' | 'clear' }>();
  const busy = React.useRef(false);
  const operation = React.useCallback(async (clear = false) => {
    if (busy.current || !target.enabled) return;
    busy.current = true;
    setLoading(true);
    try {
      if (clear) {
        await clearLogsFor(target.id, selfId);
        setLogs([]);
        setFeedback({ text: '日志已清空。', error: false, source: 'clear' });
      } else {
        setLogs(await fetchLogs(target.id, selfId));
        setFeedback((current) => current?.source === 'read' ? undefined : current);
      }
    } catch (error) {
      setFeedback({ text: `${clear ? '清空失败' : '读取失败'}：${(error as Error).message}`, error: true, source: clear ? 'clear' : 'read' });
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }, [target.id, target.enabled, selfId]);

  React.useEffect(() => {
    if (!target.enabled) return;
    void operation();
    const timer = setInterval(() => {
      if (!document.hidden && !busy.current) void operation();
    }, Math.max(2, settings.refreshSeconds) * 1000);
    return () => clearInterval(timer);
  }, [operation, settings.refreshSeconds, target.enabled]);

  if (!target.enabled) return <p role="status" className="pk-stat-sub">此插件已停用。</p>;
  return (
    <>
      {feedback && <p className="pk-stat-sub" role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
      <LogPanel
        logs={logs.slice(-settings.maxLogs)}
        loading={loading}
        minLevel={settings.minLogLevel}
        onMinLevel={onMinLevel}
        onRefresh={() => void operation()}
        onClear={() => void operation(true)}
      />
    </>
  );
}

function App() {
  const selfId = browser.runtime.id;
  const [settings, setSettings] = React.useState<HubSettings>(settingsStore.defaults);
  const [plugins, setPlugins] = React.useState<ManagedPlugin[]>([]);
  const [refreshInput, setRefreshInput] = React.useState('');
  const [maxLogsInput, setMaxLogsInput] = React.useState('');
  /** 输入校验错误（内联展示，替代被 MV3 禁用的 alert） */
  const [refreshErr, setRefreshErr] = React.useState('');
  const [maxLogsErr, setMaxLogsErr] = React.useState('');

  const [logTarget, setLogTarget] = React.useState('');
  const [loadError, setLoadError] = React.useState('');
  const [copyResult, setCopyResult] = React.useState('');

  const load = React.useCallback(async () => {
    const s = await settingsStore.get();
    setSettings(s);
    setRefreshInput(String(s.refreshSeconds));
    setMaxLogsInput(String(s.maxLogs));

    setPlugins(await discoverPlugins(selfId));
    setLoadError('');
  }, [selfId]);

  React.useEffect(() => {
    void load().catch((error) => setLoadError(String(error)));
    const refreshPlugins = () => {
      void discoverPlugins(selfId).then(setPlugins).catch((error) => setLoadError(String(error)));
    };
    const events = [browser.management.onEnabled, browser.management.onDisabled,
      browser.management.onInstalled, browser.management.onUninstalled];
    for (const event of events) event.addListener(refreshPlugins);
    return () => { for (const event of events) event.removeListener(refreshPlugins); };
  }, [load, selfId]);

  const update = React.useCallback(async (patch: Partial<HubSettings>) => {
    setSettings((s) => ({ ...s, ...patch }));
    await settingsStore.set(patch);
  }, []);

  const onRefreshSeconds = async () => {
    const v = parseInt(refreshInput, 10);
    if (Number.isFinite(v) && v >= 2) {
      setRefreshErr('');
      await update({ refreshSeconds: v });
    } else {
      setRefreshErr('刷新间隔需 ≥ 2 秒');
      setRefreshInput(String(settings.refreshSeconds));
    }
  };

  const onMaxLogs = async () => {
    const v = parseInt(maxLogsInput, 10);
    if (Number.isFinite(v) && v >= 10) {
      setMaxLogsErr('');
      await update({ maxLogs: v });
    } else {
      setMaxLogsErr('日志条数需 ≥ 10');
      setMaxLogsInput(String(settings.maxLogs));
    }
  };

  const logTargets = plugins.filter((p) => settings.showSelf || !p.isSelf);
  const selected = logTargets.find((plugin) => plugin.id === logTarget) ?? logTargets[0];

  return (
    <OptionsPage title="插件平台 · 设置">
      <Card title="⚙️ 列表与刷新">
        <Toggle
          label="列表中显示自身（管理平台）"
          checked={settings.showSelf}
          onChange={(v) => update({ showSelf: v })}
        />
        <Toggle
          label="自动刷新插件列表"
          checked={settings.autoRefresh}
          onChange={(v) => update({ autoRefresh: v })}
        />
        <Field label="刷新间隔（秒）">
          <input
            className="plugkit-input"
            type="number"
            min={2}
            value={refreshInput}
            onChange={(e) => setRefreshInput(e.target.value)}
            onBlur={onRefreshSeconds}
            style={{ width: 80 }}
          />
          <span className="pk-stat-sub" style={{ marginLeft: 8 }}>≥ 2 秒，回车或失焦生效</span>
          {refreshErr && (
            <span style={{ fontSize: 12, color: 'var(--pk-danger)', width: '100%' }}>{refreshErr}</span>
          )}
        </Field>
      </Card>

      <Card title="📋 日志监测">
        <Toggle
          label="启用日志监测"
          checked={settings.logMonitor}
          onChange={(v) => update({ logMonitor: v })}
        />
        <Field label="日志条数上限">
          <input
            className="plugkit-input"
            type="number"
            min={10}
            value={maxLogsInput}
            onChange={(e) => setMaxLogsInput(e.target.value)}
            onBlur={onMaxLogs}
            style={{ width: 80 }}
          />
          <span className="pk-stat-sub" style={{ marginLeft: 8 }}>每插件展示条数（≥ 10）</span>
          {maxLogsErr && (
            <span style={{ fontSize: 12, color: 'var(--pk-danger)', width: '100%' }}>{maxLogsErr}</span>
          )}
        </Field>
      </Card>

      <Card title="运行日志">
        {loadError && <p role="alert" className="pk-stat-sub">读取插件列表失败：{loadError}</p>}
        {settings.logMonitor ? (
          <>
            <Field label="插件">
              <select
                className="plugkit-input"
                aria-label="日志所属插件"
                value={selected?.id ?? ''}
                onChange={(e) => setLogTarget(e.target.value)}
                style={{ width: '100%' }}
              >
                {logTargets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName ?? p.name}
                    {p.isSelf ? '（本插件）' : ''}
                  </option>
                ))}
              </select>
            </Field>
            {selected ? (
              <PluginLogs
                key={selected.id + selected.enabled}
                target={selected}
                selfId={selfId}
                settings={settings}
                onMinLevel={(level) => void update({ minLogLevel: level })}
              />
            ) : <p className="pk-stat-sub">没有可查看的插件。</p>}
          </>
        ) : (
          <p className="pk-stat-sub">日志监测已关闭，可在上方「日志监测」分组开启。</p>
        )}
      </Card>

      <Card title="管理器扩展 ID">
        <Field label="用于日志授权">
          <code style={{ overflowWrap: 'anywhere', userSelect: 'all' }}>{selfId}</code>
          <Button onClick={() => {
            void navigator.clipboard.writeText(selfId).then(
              () => setCopyResult('已复制。'),
              () => setCopyResult('复制失败，可手动选中 ID。'),
            );
          }}>复制 ID</Button>
          {copyResult && <span className="pk-stat-sub" role="status">{copyResult}</span>}
        </Field>
      </Card>
      <ManagerAccess />
      <Card title="📖 说明">
        <Field label="识别">仅 manifest 含 <code>plugkit.suite</code>（或名称以 PlugKit 开头）的插件会被列出。</Field>
        <Field label="权限">management（读/开关扩展）、storage。</Field>
      </Card>
    </OptionsPage>
  );
}

createRoot(document.getElementById('app')!).render(<App />);
