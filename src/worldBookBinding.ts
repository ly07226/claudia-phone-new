// Binding-based worldbook selection, following Float Android 363630d.
//
// Float does NOT select books by worldId. It resolves a binding slot for a
// (character, app) pair and only injects the worldBookIds in that slot:
//   lib/chat-engine.ts -> lib/llm-prompt-assembler.ts resolveBinding(
//     bindings, character.id, appId)
//
// Merge order (later wins, only a non-empty worldBookIds list overrides):
//   globalDefaults -> appDefaults[appId] -> character defaults
//     -> character appOverrides[appId]
// If no layer sets worldBookIds, Float resolves to undefined -> no books.
//
// Claudia has no binding data yet (the BindingConfig type exists in
// promptTypes.ts but nothing stored it), and every existing book relies on
// the legacy scope fields (global / worldIds). So when no binding is
// configured for this character/app, selection falls back to that legacy
// scope instead of injecting nothing: global books, plus world books whose
// worldIds include the conversation's world. Once any layer sets a
// non-empty worldBookIds list for the character/app, the binding wins
// entirely and the legacy scope is ignored for that conversation.
import type { BindingConfig, BindingSlot } from './promptTypes';
import type { Conversation } from './chatTypes';
import type { Lorebook } from './loreTypes';

export type WorldBookSkipReason = 'book-disabled' | 'out-of-scope';

export interface WorldBookSelection {
  selected: Lorebook[];
  skipped: { lorebookId: string; reason: WorldBookSkipReason }[];
}

function nonEmptyIds(slot: BindingSlot | undefined): string[] | undefined {
  const ids = slot?.worldBookIds;
  return ids && ids.length > 0 ? ids : undefined;
}

/** Float resolveBinding, restricted to the fields selection needs. */
export function resolveBinding(
  bindings: BindingConfig | null | undefined,
  characterId: string,
  appId = 'chat',
): BindingSlot {
  const merged: BindingSlot = { ...(bindings?.globalDefaults ?? {}) };
  const appDefaults = bindings?.appDefaults?.[appId];
  if (appDefaults) Object.assign(merged, appDefaults);
  const character = bindings?.characterBindings?.find(
    (b) => b.characterId === characterId,
  );
  if (character) {
    Object.assign(merged, character.defaults);
    const override = character.appOverrides?.[appId];
    if (override) Object.assign(merged, override);
  }
  // worldBookIds follow Float's rule: only a non-empty list overrides, so
  // recompute it layer by layer instead of taking the last Object.assign.
  let worldBookIds = nonEmptyIds(bindings?.globalDefaults);
  worldBookIds = nonEmptyIds(appDefaults) ?? worldBookIds;
  worldBookIds = nonEmptyIds(character?.defaults) ?? worldBookIds;
  worldBookIds =
    nonEmptyIds(character?.appOverrides?.[appId]) ?? worldBookIds;
  if (worldBookIds) merged.worldBookIds = worldBookIds;
  else delete merged.worldBookIds;
  return merged;
}

/** The merged worldBookIds for this character/app, or undefined when no layer sets one. */
export function resolveWorldBookIds(
  bindings: BindingConfig | null | undefined,
  characterId: string,
  appId = 'chat',
): string[] | undefined {
  return resolveBinding(bindings, characterId, appId).worldBookIds;
}

/** True when any binding layer sets a non-empty worldBookIds list for this character/app. */
export function hasWorldBookBinding(
  bindings: BindingConfig | null | undefined,
  characterId: string,
  appId = 'chat',
): boolean {
  return resolveWorldBookIds(bindings, characterId, appId) !== undefined;
}

export type BindingWinnerLayer =
  | 'global'
  | 'app'
  | 'character'
  | 'override';

/** Which layer supplies the merged worldBookIds (null when no layer sets any). Used by the binding settings UI to show the effective result. */
export function describeBindingWinner(
  bindings: BindingConfig | null | undefined,
  characterId: string,
  appId = 'chat',
): {
  layer: BindingWinnerLayer | null;
  worldBookIds: string[] | undefined;
  enableWorldBooks: boolean | undefined;
} {
  const character = bindings?.characterBindings?.find(
    (b) => b.characterId === characterId,
  );
  const layers: { layer: BindingWinnerLayer; slot: BindingSlot | undefined }[] =
    [
      { layer: 'global', slot: bindings?.globalDefaults },
      { layer: 'app', slot: bindings?.appDefaults?.[appId] },
      { layer: 'character', slot: character?.defaults },
      { layer: 'override', slot: character?.appOverrides?.[appId] },
    ];
  let winner: BindingWinnerLayer | null = null;
  for (const { layer, slot } of layers) {
    if (slot?.worldBookIds && slot.worldBookIds.length > 0) winner = layer;
  }
  const resolved = resolveBinding(bindings, characterId, appId);
  return {
    layer: winner,
    worldBookIds: resolved.worldBookIds,
    enableWorldBooks: resolved.enableWorldBooks,
  };
}

export function selectWorldBooks(
  books: Lorebook[],
  options: {
    characterId: string;
    appId?: string;
    mode: Conversation['mode'];
    worldId?: string;
    bindings?: BindingConfig | null;
    /** Float promptProfile.enableWorldBooks; false injects no books at all. */
    enableWorldBooks?: boolean;
  },
): WorldBookSelection {
  const selected: Lorebook[] = [];
  const skipped: WorldBookSelection['skipped'] = [];
  const inScopeLegacy = (book: Lorebook): boolean =>
    book.global ||
    (options.mode === 'world' &&
      !!options.worldId &&
      book.worldIds.includes(options.worldId));

  const resolved = resolveBinding(
    options.bindings ?? null,
    options.characterId,
    options.appId ?? 'chat',
  );
  // Callers (chat / lore) don't pass enableWorldBooks yet; fall back to the
  // resolved binding slot so the setting in the binding UI actually applies.
  // Explicit caller value still wins.
  const enableWorldBooks =
    options.enableWorldBooks ?? resolved.enableWorldBooks;
  if (enableWorldBooks === false) {
    for (const book of books) {
      skipped.push({
        lorebookId: book.id,
        reason: book.enabled ? 'out-of-scope' : 'book-disabled',
      });
    }
    return { selected, skipped };
  }

  const boundIds = resolved.worldBookIds;
  if (boundIds !== undefined) {
    // Binding mode: only the resolved slot ids, deduped, enabled only.
    const wanted = new Set(boundIds);
    for (const book of books) {
      if (!book.enabled) {
        skipped.push({ lorebookId: book.id, reason: 'book-disabled' });
      } else if (wanted.has(book.id)) {
        selected.push(book);
      } else {
        skipped.push({ lorebookId: book.id, reason: 'out-of-scope' });
      }
    }
    return { selected, skipped };
  }

  // No binding configured for this character/app: legacy scope fallback, so
  // existing books keep working exactly as they did on main.
  for (const book of books) {
    if (!book.enabled) {
      skipped.push({ lorebookId: book.id, reason: 'book-disabled' });
    } else if (inScopeLegacy(book)) {
      selected.push(book);
    } else {
      skipped.push({ lorebookId: book.id, reason: 'out-of-scope' });
    }
  }
  return { selected, skipped };
}
