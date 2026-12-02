import type { PresetConfig } from './settings-types';

// Storage boundary only; preset normalization and import remain Float's logic.
// Explicit scope prevents presets leaking across phone databases.
let scope: string | undefined;
export function setPresetStorageScope(databaseName: string): void {
    if (!databaseName.trim()) throw new Error('Preset database scope required');
    scope = databaseName;
}
function key(): string {
    if (!scope) throw new Error('Preset database scope not initialized');
    return `claudia:float:presets:${encodeURIComponent(scope)}`;
}
export function readPresetsCache(): PresetConfig[] {
    const raw = window.localStorage.getItem(key());
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('Invalid preset storage');
    return parsed as PresetConfig[];
}
export function writePresetsCache(presets: PresetConfig[]): void {
    window.localStorage.setItem(key(), JSON.stringify(presets));
}
export async function writePresetsCacheAsync(presets: PresetConfig[]): Promise<void> {
    writePresetsCache(presets);
}
