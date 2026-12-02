import { setPresetStorageScope } from './preset-storage-adapter';
import { loadPresets, savePresets, parsePresetFromJson } from './preset-storage';
import type { PresetConfig } from './settings-types';
import { createBuiltinPreset } from './builtin-preset';

export function readChatPresets(databaseName: string): PresetConfig[] {
  setPresetStorageScope(databaseName);
  return loadPresets();
}
export function resolveChatPreset(databaseName: string, id?: string): PresetConfig {
  const presets = readChatPresets(databaseName);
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
