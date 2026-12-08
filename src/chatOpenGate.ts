/** Chat-open gate: while the user is opening a chat, background automation
 * must not start new heavy work, and in-flight automation must stop at its
 * next checkpoint instead of fighting the history read for IndexedDB and
 * the main thread.
 *
 * The gate is a plain counter, so nested opens are safe; every begin() must
 * be released exactly once. Deferred work is re-run once the gate drains
 * (onChatOpenIdle), never dropped: automation is delay-tolerant, the open
 * is not.
 *
 * Automation that already started keeps its own alive callback; call sites
 * compose it with the gate (`()=>!stopped && !isChatOpening()`), so an
 * in-flight summary/life/notes run aborts at its next preflight instead of
 * issuing another paid request while the user waits for their messages.
 */
let openCount = 0;
const idleListeners = new Set<() => void>();

export function beginChatOpen(): () => void {
  openCount++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (openCount > 0) openCount--;
    if (openCount === 0) {
      const listeners = [...idleListeners];
      idleListeners.clear();
      for (const listener of listeners) {
        try {
          listener();
        } catch {
          // A deferred wake must never break the open that just finished.
        }
      }
    }
  };
}

export function isChatOpening(): boolean {
  return openCount > 0;
}

/** Run cb once the gate drains. Runs immediately when no chat is opening. */
export function onChatOpenIdle(cb: () => void): () => void {
  if (openCount === 0) {
    cb();
    return () => {};
  }
  idleListeners.add(cb);
  return () => {
    idleListeners.delete(cb);
  };
}
