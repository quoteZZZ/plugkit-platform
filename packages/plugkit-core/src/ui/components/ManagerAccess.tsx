import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';
import { TRUSTED_MANAGER_KEY } from '../../messaging/access';
import { Button } from './Button';
import { Card } from './Card';

export function ManagerAccess() {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(true);
  const [feedback, setFeedback] = useState('');

  useEffect(() => {
    void browser.storage.local.get(TRUSTED_MANAGER_KEY).then((raw) => {
      setValue(String(raw[TRUSTED_MANAGER_KEY] ?? ''));
    }).catch(() => setFeedback('无法读取授权设置，请重新打开此页。')).finally(() => setBusy(false));
  }, []);

  async function save() {
    const id = value.trim();
    setBusy(true);
    try {
      if (id) await browser.storage.local.set({ [TRUSTED_MANAGER_KEY]: id });
      else await browser.storage.local.remove(TRUSTED_MANAGER_KEY);
      setValue(id);
      setFeedback(id ? '已授权。' : '已撤销。');
    } catch {
      setFeedback('授权设置保存失败，请重试。');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title="管理器日志访问">
      <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <label>
          管理器扩展 ID
          <input
            className="plugkit-input"
            value={value}
            onChange={(event) => { setValue(event.target.value); setFeedback(''); }}
            disabled={busy}
            style={{ display: 'block', width: '100%', margin: '8px 0' }}
          />
        </label>
        <p className="pk-stat-sub">从管理器设置复制 ID。授权后，管理器可以读取和清空本插件的日志。留空并点保存即可撤销。</p>
        <Button type="submit" disabled={busy}>保存</Button>
        {feedback && <p className="pk-stat-sub" role="status">{feedback}</p>}
      </form>
    </Card>
  );
}
