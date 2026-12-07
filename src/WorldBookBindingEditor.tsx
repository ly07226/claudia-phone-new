import { useEffect, useState } from "react";
import { db, type Character } from "./store";
import type { Lorebook } from "./loreTypes";
import {
  CONTENT_APP_IDS,
  CONTENT_APP_LABELS,
  type BindingConfig,
  type BindingSlot,
  type ContentAppId,
} from "./promptTypes";
import {
  defaultBindingConfig,
  loadBindingConfig,
  saveBindingConfig,
} from "./worldBookBindingStorage";
import { describeBindingWinner } from "./worldBookBinding";

/**
 * Binding settings UI, mounted on the Lorebooks page.
 *
 * Lets the user pick which worldbooks apply at each Float binding layer
 * (global -> app -> character -> character x app), instead of editing
 * localStorage by hand. Saving is immediate: every change writes the
 * config through worldBookBindingStorage, and the next chat resolves it
 * through resolveBinding / selectWorldBooks. Layers that select no books
 * do not override anything; when no layer selects books for a
 * character/app, the legacy scope rule still applies (global books +
 * the conversation world's books).
 */

type EnableChoice = "" | "on" | "off";

function enableToChoice(value: boolean | undefined): EnableChoice {
  if (value === true) return "on";
  if (value === false) return "off";
  return "";
}

function choiceToEnable(choice: EnableChoice): boolean | undefined {
  if (choice === "on") return true;
  if (choice === "off") return false;
  return undefined;
}

/** Only the two keys this UI owns; every other slot field is preserved. */
function withSlotKeys(
  slot: BindingSlot | undefined,
  patch: { worldBookIds?: string[]; enableWorldBooks?: boolean },
): BindingSlot {
  const next: BindingSlot = { ...(slot ?? {}) };
  if (patch.worldBookIds === undefined || patch.worldBookIds.length === 0) {
    delete next.worldBookIds;
  } else {
    next.worldBookIds = patch.worldBookIds;
  }
  if (patch.enableWorldBooks === undefined) {
    delete next.enableWorldBooks;
  } else {
    next.enableWorldBooks = patch.enableWorldBooks;
  }
  return next;
}

function slotIsEmpty(slot: BindingSlot | undefined): boolean {
  return !slot || Object.keys(slot).length === 0;
}

function BookChecklist({
  books,
  selected,
  onToggle,
  label,
}: {
  books: Lorebook[];
  selected: string[];
  onToggle: (id: string, checked: boolean) => void;
  label: string;
}) {
  if (!books.length) {
    return <p className="hint">暂无世界书，先新建或从文件导入。</p>;
  }
  return (
    <div role="group" aria-label={label}>
      {books.map((b) => (
        <label key={b.id} className="lore-check">
          <input
            type="checkbox"
            disabled={!b.enabled}
            checked={selected.includes(b.id)}
            onChange={(e) => onToggle(b.id, e.target.checked)}
          />
          {b.name}
          {!b.enabled && "（未启用，选了也不会注入）"}
        </label>
      ))}
    </div>
  );
}

function EnableWorldBooksSelect({
  value,
  onChange,
  label,
}: {
  value: boolean | undefined;
  onChange: (value: boolean | undefined) => void;
  label: string;
}) {
  return (
    <label>
      {label}
      <select
        aria-label={label}
        value={enableToChoice(value)}
        onChange={(e) =>
          onChange(choiceToEnable(e.target.value as EnableChoice))
        }
      >
        <option value="">未设置（按上一层）</option>
        <option value="on">开启</option>
        <option value="off">关闭（这次不注入任何世界书）</option>
      </select>
    </label>
  );
}

const LAYER_LABELS = {
  global: "全局默认",
  app: "应用默认",
  character: "角色默认",
  override: "角色在某个应用的专门设置",
} as const;

export function WorldBookBindingEditor() {
  const [books, setBooks] = useState<Lorebook[]>([]);
  const [characters, setCharacters] = useState<Character[]>([]);
  const [config, setConfig] = useState<BindingConfig>(() =>
    defaultBindingConfig(),
  );
  const [error, setError] = useState("");
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [appLayerApp, setAppLayerApp] = useState<ContentAppId>("chat");
  const [charLayerId, setCharLayerId] = useState("");
  const [overrideCharId, setOverrideCharId] = useState("");
  const [overrideApp, setOverrideApp] = useState<ContentAppId>("chat");
  const [previewCharId, setPreviewCharId] = useState("");
  const [previewApp, setPreviewApp] = useState<ContentAppId>("chat");

  useEffect(() => {
    void Promise.all([db.lorebooks.toArray(), db.characters.toArray()])
      .then(([rows, chars]) => {
        setBooks(
          [...rows].sort((a, b) => a.name.localeCompare(b.name, "zh")),
        );
        const sorted = [...chars].sort((a, b) =>
          a.name.localeCompare(b.name, "zh"),
        );
        setCharacters(sorted);
        setCharLayerId((old) => old || sorted[0]?.id || "");
        setOverrideCharId((old) => old || sorted[0]?.id || "");
        setPreviewCharId((old) => old || sorted[0]?.id || "");
      })
      .catch(() => setError("无法读取世界书或角色，请检查本地存储。"));
    setConfig(loadBindingConfig(db.name) ?? defaultBindingConfig());
  }, []);

  function update(next: BindingConfig) {
    try {
      saveBindingConfig(db.name, next);
      setConfig(next);
      setSavedAt(Date.now());
      setError("");
    } catch {
      setError("绑定保存失败，原配置未覆盖。");
    }
  }

  function setGlobalSlot(slot: BindingSlot) {
    update({ ...config, globalDefaults: slot });
  }

  function setAppSlot(app: ContentAppId, slot: BindingSlot) {
    const appDefaults = { ...(config.appDefaults ?? {}) };
    if (slotIsEmpty(slot)) delete appDefaults[app];
    else appDefaults[app] = slot;
    update({ ...config, appDefaults });
  }

  function setCharacterSlot(
    characterId: string,
    mutate: (binding: {
      characterId: string;
      defaults: BindingSlot;
      appOverrides: Partial<Record<string, BindingSlot>>;
    }) => void,
  ) {
    const characterBindings = config.characterBindings.map((b) => ({
      ...b,
      defaults: { ...b.defaults },
      appOverrides: { ...b.appOverrides },
    }));
    let entry = characterBindings.find((b) => b.characterId === characterId);
    if (!entry) {
      entry = { characterId, defaults: {}, appOverrides: {} };
      characterBindings.push(entry);
    }
    mutate(entry);
    update({ ...config, characterBindings });
  }

  function toggleBook(
    slot: BindingSlot | undefined,
    setSlot: (slot: BindingSlot) => void,
  ) {
    return (id: string, checked: boolean) => {
      const ids = [...(slot?.worldBookIds ?? [])];
      if (checked && !ids.includes(id)) ids.push(id);
      if (!checked) ids.splice(ids.indexOf(id), 1);
      setSlot(
        withSlotKeys(slot, {
          worldBookIds: ids,
          enableWorldBooks: slot?.enableWorldBooks,
        }),
      );
    };
  }

  const appSlot = config.appDefaults?.[appLayerApp];
  const charBinding = config.characterBindings.find(
    (b) => b.characterId === charLayerId,
  );
  const overrideBinding = config.characterBindings.find(
    (b) => b.characterId === overrideCharId,
  );
  const overrideSlot = overrideBinding?.appOverrides?.[overrideApp];

  const previewWinner = previewCharId
    ? describeBindingWinner(config, previewCharId, previewApp)
    : null;
  const previewNames = previewWinner?.worldBookIds?.map(
    (id) => books.find((b) => b.id === id)?.name ?? id,
  );

  return (
    <section className="card" aria-label="世界书绑定设置">
      <h3>世界书绑定：哪个角色在哪个应用里读哪几本</h3>
      <p>
        按这个顺序决定，后面的盖过前面的：全局默认 → 应用默认 → 角色默认
        → 角色在某个应用的专门设置。只有选了书的那一层才生效；哪一层都没选书，就按老规矩来（全局世界书
        + 当前世界的世界书）。
      </p>
      <p className="hint">
        改完立刻保存，下次聊天就按新的绑定选书。不用重启，也不用重新部署。
      </p>
      {error && (
        <p className="api-error" role="alert">
          {error}
        </p>
      )}
      {savedAt !== null && !error && (
        <p className="hint" role="status">
          已保存。
        </p>
      )}

      <h4>1. 全局默认：所有角色、所有应用都先按这里来</h4>
      <p className="hint">没选书 = 这一层不做决定，继续往下看。</p>
      <BookChecklist
        books={books}
        selected={config.globalDefaults.worldBookIds ?? []}
        onToggle={toggleBook(config.globalDefaults, setGlobalSlot)}
        label="全局默认世界书"
      />
      <EnableWorldBooksSelect
        value={config.globalDefaults.enableWorldBooks}
        onChange={(value) =>
          setGlobalSlot(
            withSlotKeys(config.globalDefaults, {
              worldBookIds: config.globalDefaults.worldBookIds,
              enableWorldBooks: value,
            }),
          )
        }
        label="世界书总开关"
      />
      <div className="api-actions">
        <button
          type="button"
          disabled={slotIsEmpty(config.globalDefaults)}
          onClick={() => setGlobalSlot({})}
        >
          清空全局默认
        </button>
      </div>

      <h4>2. 应用默认：这个应用里所有角色都先按这里来</h4>
      <p className="hint">会盖过全局默认；没选书 = 不做决定。</p>
      <label>
        应用
        <select
          aria-label="应用默认的应用"
          value={appLayerApp}
          onChange={(e) => setAppLayerApp(e.target.value as ContentAppId)}
        >
          {CONTENT_APP_IDS.map((id) => (
            <option key={id} value={id}>
              {CONTENT_APP_LABELS[id]}
            </option>
          ))}
        </select>
      </label>
      <BookChecklist
        books={books}
        selected={appSlot?.worldBookIds ?? []}
        onToggle={toggleBook(appSlot, (slot) => setAppSlot(appLayerApp, slot))}
        label="应用默认世界书"
      />
      <div className="api-actions">
        <button
          type="button"
          disabled={slotIsEmpty(appSlot)}
          onClick={() => setAppSlot(appLayerApp, {})}
        >
          清空此应用默认
        </button>
      </div>

      <h4>3. 角色默认：这个角色在所有应用里都先按这里来</h4>
      <p className="hint">会盖过全局默认和应用默认；没选书 = 不做决定。</p>
      <label>
        角色
        <select
          aria-label="角色默认的角色"
          value={charLayerId}
          onChange={(e) => setCharLayerId(e.target.value)}
        >
          {characters.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      {charLayerId ? (
        <>
          <BookChecklist
            books={books}
            selected={charBinding?.defaults.worldBookIds ?? []}
            onToggle={toggleBook(charBinding?.defaults, (slot) =>
              setCharacterSlot(charLayerId, (entry) => {
                entry.defaults = slot;
              }),
            )}
            label="角色默认世界书"
          />
          <EnableWorldBooksSelect
            value={charBinding?.defaults.enableWorldBooks}
            onChange={(value) =>
              setCharacterSlot(charLayerId, (entry) => {
                entry.defaults = withSlotKeys(entry.defaults, {
                  worldBookIds: entry.defaults.worldBookIds,
                  enableWorldBooks: value,
                });
              })
            }
            label="这个角色的世界书开关"
          />
          <div className="api-actions">
            <button
              type="button"
              disabled={slotIsEmpty(charBinding?.defaults)}
              onClick={() =>
                setCharacterSlot(charLayerId, (entry) => {
                  entry.defaults = {};
                })
              }
            >
              清空此角色默认
            </button>
          </div>
        </>
      ) : (
        <p className="hint">暂无角色。</p>
      )}

      <h4>4. 角色在某个应用的专门设置：只对这个角色在这个应用里生效</h4>
      <p className="hint">优先级最高；没选书 = 不做决定。</p>
      <label>
        角色
        <select
          aria-label="专门设置的角色"
          value={overrideCharId}
          onChange={(e) => setOverrideCharId(e.target.value)}
        >
          {characters.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        应用
        <select
          aria-label="专门设置的应用"
          value={overrideApp}
          onChange={(e) => setOverrideApp(e.target.value as ContentAppId)}
        >
          {CONTENT_APP_IDS.map((id) => (
            <option key={id} value={id}>
              {CONTENT_APP_LABELS[id]}
            </option>
          ))}
        </select>
      </label>
      {overrideCharId ? (
        <>
          <BookChecklist
            books={books}
            selected={overrideSlot?.worldBookIds ?? []}
            onToggle={toggleBook(overrideSlot, (slot) =>
              setCharacterSlot(overrideCharId, (entry) => {
                const overrides = { ...entry.appOverrides };
                if (slotIsEmpty(slot)) delete overrides[overrideApp];
                else overrides[overrideApp] = slot;
                entry.appOverrides = overrides;
              }),
            )}
            label="角色在应用里的专门设置世界书"
          />
          <div className="api-actions">
            <button
              type="button"
              disabled={slotIsEmpty(overrideSlot)}
              onClick={() =>
                setCharacterSlot(overrideCharId, (entry) => {
                  const overrides = { ...entry.appOverrides };
                  delete overrides[overrideApp];
                  entry.appOverrides = overrides;
                })
              }
            >
              清空此专门设置
            </button>
          </div>
        </>
      ) : (
        <p className="hint">暂无角色。</p>
      )}

      <h4>现在实际会用哪几本？</h4>
      <p className="hint">
        选一个角色和一个应用，这里按上面的规则算给你看，改完立刻就能对上。
      </p>
      <label>
        角色
        <select
          aria-label="预览的角色"
          value={previewCharId}
          onChange={(e) => setPreviewCharId(e.target.value)}
        >
          {characters.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        应用
        <select
          aria-label="预览的应用"
          value={previewApp}
          onChange={(e) => setPreviewApp(e.target.value as ContentAppId)}
        >
          {CONTENT_APP_IDS.map((id) => (
            <option key={id} value={id}>
              {CONTENT_APP_LABELS[id]}
            </option>
          ))}
        </select>
      </label>
      {previewWinner ? (
        previewWinner.enableWorldBooks === false ? (
          <p>世界书开关已关：这次不会注入任何世界书。</p>
        ) : previewWinner.worldBookIds ? (
          <p>
            实际会用这几本：{previewNames?.join("、")}（由
            {LAYER_LABELS[previewWinner.layer ?? "global"]}决定）
          </p>
        ) : (
          <p>
            这一层都没配书：按老规矩来——全局世界书 + 当前世界的世界书。
          </p>
        )
      ) : (
        <p className="hint">暂无角色，无法预览。</p>
      )}
    </section>
  );
}
