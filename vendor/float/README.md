# Recovered Float prompt assembler

Restored from the user-supplied 12.2.zip. Reference Android revision: `363630d47198a193e1ed03a5a1af6dfdd58aa70e`. The assembler retains the recovered storage/platform adapters; it is not an unmodified upstream file or a complete Float port.

The existing normal-chat integration calls `src/float/live-chat-context.ts` -> `request-context.ts` -> this assembler. No second Marker or preset engine is introduced. Dormant dwelling/persona-drift/native shopping/group-admin interfaces are not implemented; unused staging modules are not included in this branch.

See [the acceptance report](../../docs/float-persona-recovery-acceptance-20261202.md) for the exact call chain, original behavior comparison, fixes, passing HTTP mocks, retained failed assertions, and merge blockers. This branch is a Draft and is **not merge ready**.
