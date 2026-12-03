import { setPresetStorageScope } from './chatPresetPersistence';
import { loadPresets, savePresets, parsePresetFromJson } from './chatPresetStorage';
import type { PresetConfig } from './promptTypes';
import { createBuiltinPreset } from './builtinChatPreset';

export function readChatPresets(databaseName: string, persist = true): PresetConfig[] {
  setPresetStorageScope(databaseName);
  return loadPresets(persist);
}
export const DISABLED_PRESET_ID='__chat_preset_off__';
export function resolveChatPreset(databaseName: string, id?: string): PresetConfig|null {
  if(id===DISABLED_PRESET_ID)return null;
  const presets = readChatPresets(databaseName, false);
  // An unset default must never prevent the saved character persona from being assembled.
  // Explicitly selected presets still fail closed when missing; do not silently replace them.
  if (!id) return presets.find(p => p.builtIn) ?? createBuiltinPreset();
  const preset = presets.find(p => p.id === id);
  if (!preset) throw new Error('未找到指定预设');
  return preset;
}
export function importChatPreset(databaseName: string, json: string): PresetConfig {
  const preset = parsePresetFromJson(json);
  if (!preset) throw new Error('预设格式无效');
  const presets = readChatPresets(databaseName);
  savePresets([...presets, preset]);
  return preset;
}
export function exportChatPreset(databaseName: string, id: string): string {
  return JSON.stringify(resolveChatPreset(databaseName, id), null, 2);
}
