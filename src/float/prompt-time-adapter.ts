// Explicit per-request setting should be passed to resolvePromptTimeAware.
// Until the chat bridge is connected, retain Float's default (enabled).
export function readPromptTimeAware(): boolean {
  return true;
}
