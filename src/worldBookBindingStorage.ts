// Storage boundary for the worldbook binding configuration only.
// Mirrors chatPresetPersistence: localStorage, scoped per phone database,
// so no Dexie schema version bump is needed for a config that has no UI yet.
import type { BindingConfig } from './promptTypes';

export function bindingStorageKey(databaseName: string): string {
  return `claudia:float:bindings:${encodeURIComponent(databaseName)}`;
}

export function defaultBindingConfig(): BindingConfig {
  return { globalDefaults: {}, characterBindings: [] };
}

/** Returns null when nothing is stored (legacy scope fallback applies) or the stored value is invalid. */
export function loadBindingConfig(
  databaseName: string,
): BindingConfig | null {
  if (typeof window === 'undefined') return null;
  const raw = window.localStorage.getItem(bindingStorageKey(databaseName));
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const config = parsed as Partial<BindingConfig>;
    return {
      globalDefaults: config.globalDefaults ?? {},
      ...(config.appDefaults ? { appDefaults: config.appDefaults } : {}),
      characterBindings: Array.isArray(config.characterBindings)
        ? config.characterBindings
        : [],
    };
  } catch {
    return null;
  }
}

export function saveBindingConfig(
  databaseName: string,
  config: BindingConfig,
): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(
    bindingStorageKey(databaseName),
    JSON.stringify(config),
  );
}
