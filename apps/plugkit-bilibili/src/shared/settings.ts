import { createStorage, sendMessage } from '@plugkit/core';
import { DEFAULT_SETTINGS, type BiliSettings } from './types';

export const SETTINGS_KEY = 'plugkit:bili:settings';
export const UPDATE_SETTINGS = 'bili/updateSettings';
export const settingsStore = createStorage<BiliSettings>('bili:settings', DEFAULT_SETTINGS);

export async function updateSettings(patch: Partial<BiliSettings> | null): Promise<void> {
  const response = await sendMessage<Partial<BiliSettings> | null, { ok: boolean }>(UPDATE_SETTINGS, patch);
  if (!response?.ok) throw new Error('设置保存失败，请重试。');
}
