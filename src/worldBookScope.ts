// Universal worldbook selection: every character reads the same books.
//
// A book is in scope when it is global, or when the conversation is in a
// world and the book belongs to that world. Disabled books never inject.
// There is no per-character or per-app binding: the old binding engine
// (worldBookBinding.ts / worldBookBindingStorage.ts) was removed because
// worldbooks are shared by all characters.
import type { Conversation } from './chatTypes';
import type { Lorebook } from './loreTypes';

export type WorldBookSkipReason = 'book-disabled' | 'out-of-scope';

export interface WorldBookSelection {
  selected: Lorebook[];
  skipped: { lorebookId: string; reason: WorldBookSkipReason }[];
}

export function selectWorldBooks(
  books: Lorebook[],
  options: {
    mode: Conversation['mode'];
    worldId?: string;
  },
): WorldBookSelection {
  const selected: Lorebook[] = [];
  const skipped: WorldBookSelection['skipped'] = [];
  for (const book of books) {
    if (!book.enabled) {
      skipped.push({ lorebookId: book.id, reason: 'book-disabled' });
    } else if (
      book.global ||
      (options.mode === 'world' &&
        !!options.worldId &&
        book.worldIds.includes(options.worldId))
    ) {
      selected.push(book);
    } else {
      skipped.push({ lorebookId: book.id, reason: 'out-of-scope' });
    }
  }
  return { selected, skipped };
}
