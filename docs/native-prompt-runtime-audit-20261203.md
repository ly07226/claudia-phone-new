# 人设、世界书与预设原生融合：审计与验收结论

本轮已在 `feat/native-preset-runtime-20261202` 实施代码融合，并保留 PR #125 的会话身份校验。main、PR #125、PR #126 和 Production 未修改。

唯一聊天链路现在是：现有数据库 → 原生角色/世界书/历史/记忆读取 → 预设顺序与 Marker → 宏展开和深度插入 → 原生请求消息 → 现有 Provider。没有 Float 角色转换对象、第二套激活器、正文片段裁剪或聊天兜底组装器。

**实际验收：334 项，311 通过、23 失败、0 跳过。人设/世界书/预设专项 39 项全部通过；TypeScript、Production build 均退出 0。** 所有模型响应均为本地模拟，不是付费 Gemini 或 iPhone 真机验收。

已修复并建立失败复现：操作输入宏错误、表情包目录遗漏、角色名单宏遗漏、旧内置预设升级重开 Marker、内部 system/tool 记录被当作玩家聊天、Gemini 改写助手预填、默认前置世界书排错位置，以及只读解析隐式写入预设。人设正文不写入预设；长人设和命中世界书不再被请求时的统一字符门槛拒绝或裁片。

**仍不具备合并条件。** 剩余 23 项为：17 项旧提示词/裁剪/触发契约断言、2 项历史引用定位超时、4 项旧世界书测试入口超时。旧断言未删除、跳过或放宽。新的第二页实际桌面入口测试已完成世界书新增、编辑、启停、导出；不能据此把旧四项未到达的后续业务断言写成通过。5,000 条引用超时本轮没有独立 main 对照，不能排除新增性能影响。详细逐项证据、原版差异、兼容边界和复现命令见下文及结果 JSON。

本文后续为完整技术记录；所有重复复测都未累加为独立通过数。等待用户评审，禁止自动合并或生产发布。

---

# Native persona, lore and preset runtime audit — 2026-12-03

Status: independent Draft PR; **not approved for merge or production**. Mocked HTTP acceptance is distinct from real Gemini and iPhone acceptance.

## Baselines and scope

- main at start: `2e914cc5a013729631b507cdb410281b530b3d20`.
- PR #125: Draft/Open, `269c249b36d1e1e95eb1a43c3d55cbbf4c489ce6`.
- PR #126: Draft/Open, `8e2eba521c1bc6784970aeec15bd943804598847`.
- Upstream actually read: `cxk080/float-android111`, `363630d47198a193e1ed03a5a1af6dfdd58aa70e`.
- Branch: `feat/native-preset-runtime-20261202`.
- Implementation commits: `261e4b89ace321394354d967aaf15717a727e1a1`, `0afd38ae56e38f3e0eeb83497e7ffa57879e61ef`.
- The final complete run was executed against `0afd38a` with frozen sources and a freshly started persistent Vite. Subsequent changes are documentation only.

No main merge/push, deployment configuration changes, production deployment, database-version changes or paid model calls were performed. PR #125/#126 were not modified or merged. The other worktrees were preserved.

## Confirmed problems and changes

| Evidence / condition | Change |
|---|---|
| main assembled a fixed system string and rejected profile/world/time text at 24,000 characters; user input and composer were capped at 8,000; persona editor at 16,000 | Retire those request/UI text gates. No substitute larger character threshold. Full recent utterances and activated lore are retained. Existing image/file-format safety checks remain. |
| PR #126 converted native characters/messages/books into parallel structures; lore had already been activated and excerpted before assembler execution | Native `Character`, `World`, `WorldCharacterProfile`, `Message`, `Lorebook`, `LoreEntry` and `UserIdentity` records now directly enter native assembly. No `toFloat*`, `buildLiveChatContext`, `activateAllWorldBooks` or vendor engine path. |
| Old lore planner had separate instant/history, secondary gates, compatibility pause, per-book/combined text budgets and `retrieveLorePassages` | Activation is owned by `inspectWorldBookEntry` in `promptAssembler.ts`. Legacy preview/non-chat APIs delegate to it. Deprecated passage retrieval returns full content. No keyword-ranked content selection or partial injected entries. |
| The old regex worker was a separate executor | Worker retired. Existing UI validation/preview uses the same original cached parser. Invalid syntax skips the affected entry rather than the whole conversation. |
| PR #125's session index could resolve another owner without a guard in main | Preserve its exact character/mode/world identity checks at both existing-conversation reads and transactional creation rechecks. No data is deleted or rebound. |
| Initial native integration used an unrecognised `{{currentInput}}` operation macro, omitted the native sticker catalogue, and did not provide other native names for `realCharacterList` | Three real-service/HTTP reproductions failed before repair. Use original `{{input}}`; restore the existing ranked catalogue through an editable preset entry; provide existing native names when that macro is requested. No other character's persona is injected. |
| Literal memory/sticker data containing `{{description}}` could expand into a disabled persona | Preserve literal-data encoding at these data boundaries. Trusted character/preset/worldbook macros still expand. No memory schema or summarisation rules are rebuilt. |
| Preset resolution wrote defaults on its first ostensibly read-only request; malformed storage silently fell back | Read-only request resolution does not persist defaults. Corruption produces a visible error without replacing stored content or issuing a model request. |
| Old builtin-version upgrade reset a user's disabled description Marker | Keep old saved contents/order/toggles; a version bump alone cannot authorise reset. Factory reset remains an explicit operation. This is a deliberate storage-safety difference from upstream, not a second assembly rule. |
| Legacy Gemini serialization relabelled/rewrote depth-system text and leading/trailing assistant turns | Follow upstream `splitLeadingSystemMessages` / `compactGeminiContents`: only a leading system prefix becomes `systemInstruction`; later system text stays at its slot as user text, without extra labels; assistant prefill stays model-role. Omit empty systemInstruction. |
| New default order had worldInfoBefore behind the description | Correct the native default configuration so before-profile → persona/style → after-profile. Do not override custom order. Strengthened actual HTTP assertions failed on both adapters before correction and passed afterward. |
| Source diagnostics lost granularity after native block merging | Capture read-only source/activation metadata during the same pass, before aggregation. Do not rerun activation, probability or macro expansion for diagnostics. |

## Current single chat chain

`chatService.sendMessage / continuation / proactiveMessages`
→ `chatContext.buildContext`
→ read existing records and active branch
→ `chatPresets.resolveChatPreset`
→ `promptAssembler.assemblePromptPayload`
→ one native lore activation + original processing order/Marker/macro/depth rules
→ native `ContextMessage[]`
→ `chatProvider` serialisation and existing transport/response/persistence.

The same `buildContext` export is still used by existing background/QQ/WeChat snapshot callers; no new live-chat wrapper or fallback builder is introduced. Those integrations' business code is untouched. Social/private-note generation retain their own existing business prompts; their existing lore API now shares the same activation implementation. They are not a second newly introduced character-chat engine.

| Native source | Usage |
|---|---|
| `Character.persona` | charDescription, and explicit description macro |
| `Character.speakingStyle` | charPersonality / personality macro |
| `World.description/rules/background`, `WorldCharacterProfile.setting` | Read directly into the description block in World mode only |
| Native `LoreEntry.primaryKeys/regex/enabled/constant/useProbability/probability` | One original-style activation pass |
| Native lore positions/priority | Before/after Marker target or depth insertion; high native priority maps to earlier original insertion order |
| Existing memory/recall services | Read-only, scoped projections into memoryCore/memoryLongTerm; original provenance/deletion checks retained |
| Native active Message path | Full recent approximately 30 messages; internal system/tool database records are not promoted to user dialogue |

The internal request/block types carry protocol/debug metadata, not a parallel persisted character/world/message model. Character bodies are never copied into presets. Existing preset storage key `claudia:float:presets:<database>` is retained solely for recovery compatibility; the management interface has no Float branding.

## Original behaviour versus native boundaries

Actually compared: upstream `lib/llm-prompt-assembler.ts`, `macro-engine.ts`, `builtin-preset.ts`, `settings-types.ts`, preset storage/scope helpers, time helpers, and `llm-provider-adapter.ts`.

Retained: Marker enable/order precedence, prompt_order synthesis and duplicate handling, macros, XML wrapping, depth sorting, constant-before-probability semantics, case-insensitive activation and last-10-history activation window, preset-controlled absence of persona/memory/book blocks. No hidden static fallback is appended after custom assembly. Persona outer whitespace follows the original trim behaviour; internal paragraphs and stored source remain unchanged.

Native field compatibility: keyword arrays are consumed directly, so regex quantifier commas are not split into fake keywords; slash-delimited native/imported regex keys use the original shared parser. Existing secondary/instant/scanAssistant/charBudget/compatibility metadata remains stored/exportable but is not an extra activation or excerpting gate. The UI explains that distinction.

The fresh native default contains Claudia's existing instructions as editable preset entries. Android-only app/action examples and a new fixed 15-character writing instruction are not imported into the default. Existing saved/custom presets are not overwritten. Explicit user-authored description macros can still reference the card, including multiple references, according to original rules; “no duplicate injection” means no accidental dual assembly/fallback, not censorship of explicit templates.

No Android tool/skills/group/dwelling business models are added. Existing provider/API generation settings remain authoritative; known model output limits bound output, not persona character length. No exact model tokenizer is invented. A real provider can still reject inputs exceeding its actual context window; the system does not silently summarise the persona or automatically loop paid retries.

## Acceptance commands and environment

Node `v24.19.0`, npm `11.9.0`, existing package-lock/dependency versions. No package-manager change or dependency upgrade. Browser tests use Chromium with iPhone-sized viewports, not real Safari.

```sh
npm run typecheck
npm run build
npm run test:chat-regression -- \
  tests/native-preset-request.spec.ts tests/native-preset-ui.spec.ts \
  tests/native-preset-addons.spec.ts tests/proactive-chat.spec.ts \
  tests/lore.spec.ts --workers=4
```

Final result: **311 passed / 23 failed / 0 skipped; acceptance exit 1.

| Final group | Passed | Failed | Skipped |
|---|---:|---:|---:|
| chat-regression (288) | 269 | 19 | 0 |
| native (39) | 39 | 0 | 0 |
| legacy-lore (4) | 0 | 4 | 0 |
| proactive (3) | 3 | 0 | 0 |
**. These are unique final-run cases; repeated pre/post reproductions are not accumulated as additional passing tests. Individual failures and assertions are listed in the accompanying result JSON.

Coverage through actual chatService/transport and persisted records includes long persona/input above old limits, persona edit/switch, Daily/World scope, disabled/missing/repeated/custom Marker/order, actual Gemini and OpenAI-compatible payloads, multi-books, full body, regex and invalid syntax, constant/probability/disabled, priority/depth, memory/history coexistence, literal data macro protection, previous session guard, native catalogue, proactive request/persistence, old preset opt-outs, internal-message roles, and native UI at 390/430 pixels. The corrected desktop navigation also exercises worldbook create/edit/toggle/export and reads the stored record.

TypeScript: exit 0. Production build: exit 0; existing large-chunk warning remains. The original regression assertions have not been deleted, skipped or loosened.

## Remaining failures and merge decision

| Failing case | Category | Actual / expected |
|---|---|---|
| `tests/chat-context-regression.spec.ts:18` — 最终请求：人物卡完整、当前行动在末尾、Daily/World/角色/记忆作用域隔离 openai-compatible | legacy-prompt-contract | Error: expect(received).toContain(expected) // indexOf; Expected substring: "仅此作用域核心0" |
| `tests/chat-context-regression.spec.ts:18` — 最终请求：人物卡完整、当前行动在末尾、Daily/World/角色/记忆作用域隔离 gemini | legacy-prompt-contract | Error: expect(received).toBe(expected) // Object.is equality; Expected: "我现在要去上班，不是去休息。"; Received: "</shortTermMemory>" |
| `tests/chat-context-regression.spec.ts:43` — 确定性旧请求契约：基础提示/角色顺序不变；Story配置、节点及选项变化不影响World/Daily请求 | legacy-prompt-contract | Error: expect(received).toEqual(expected) // deep equality |
| `tests/chat-history-window.spec.ts:21` — 历史旧引用、复杂CSS、编辑删除与分支返回 5000 | history-restoration-unresolved | Error: expect(locator).toContainText(expected) failed; Expected substring: "抬起头"; Error: element(s) not found |
| `tests/chat-history-window.spec.ts:21` — 历史旧引用、复杂CSS、编辑删除与分支返回 10000 | history-restoration-unresolved | Error: expect(locator).toContainText(expected) failed; Expected substring: "抬起头"; Error: element(s) not found |
| `tests/daily-reply-integrity.spec.ts:84` — Daily 恢复原有回复长度请求：无新增简洁指导，人设与用户长内容要求完整保留 | legacy-prompt-contract | Error: expect(received).toContain(expected) // indexOf; Expected substring: "保留我的个性" |
| `tests/daily-reply-integrity.spec.ts:143` — 恢复原有篇幅行为仍保留预算安全：接近上限的人设与当前消息完整保留 | legacy-prompt-contract | Error: expect(received).toContain(expected) // indexOf; Expected substring: "完整人格；条件未发生不能触发条件台词。必要设定" |
| `tests/lore-trigger.spec.ts:4` — 即时不追溯旧句，旧条目保留历史/AI；窗口先截取再排除AI | legacy-prompt-contract | Error: expect(received).toMatchObject(expected) |
| `tests/lore-trigger.spec.ts:18` — 常驻独立、禁用/概率/辅助条件/预算诊断及元数据保真 | legacy-prompt-contract | Error: expect(received).toBe(expected) // Object.is equality; Expected: "compatibility-paused"; Received: "injected" |
| `tests/lore-trigger.spec.ts:43` — 真实上下文、正则来源、停用及角色/世界隔离，历史记录不变 | legacy-prompt-contract | Error: expect(received).toContain(expected) // indexOf; Expected substring: "TEMP_RULE" |
| `tests/lore-trigger.spec.ts:75` — 长篇常驻规则优先完整注入，空间不足省略并明确诊断而不中断聊天 | legacy-prompt-contract | Error: expect(received).toBe(expected) // Object.is equality; Expected: "always"; Received: "optional" |
| `tests/lore-trigger.spec.ts:94` — 长篇关键词条目按相关片段检索，不暴露检索过程 | legacy-prompt-contract | Error: expect(received).toBeLessThan(expected); Expected: < 1200; Received:   5027 |
| `tests/lore.spec.ts:9` — 手机原生世界书与条目 CRUD、启停、关键词编辑、导出 | legacy-desktop-entry | Error: locator.click: Test timeout of 60000ms exceeded. |
| `tests/lore.spec.ts:87` — 常驻、命中、未命中、辅助逻辑、禁用、预算和世界隔离 | legacy-desktop-entry | Error: locator.click: Test timeout of 60000ms exceeded. |
| `tests/lore.spec.ts:210` — ST 适配、未知字段、预览确认、失败保护与 Native 往返 | legacy-desktop-entry | Error: locator.click: Test timeout of 60000ms exceeded. |
| `tests/lore.spec.ts:327` — v3 到 v4 增量迁移保留每张旧表，事务失败不留下半本世界书 | legacy-desktop-entry | Error: locator.click: Test timeout of 60000ms exceeded. |
| `tests/memory-context.spec.ts:4` — 实际模型请求作用域隔离、核心长期注入、短期不重复 openai-compatible | legacy-prompt-contract | Error: expect(received).toContain(expected) // indexOf; Expected substring: "独立核心事实0" |
| `tests/memory-context.spec.ts:34` — 世界书、时间、引用、图片与记忆共存于实际请求 openai-compatible | legacy-prompt-contract | Error: expect(received).toContain(expected) // indexOf; Expected substring: "固定人设不可改变" |
| `tests/memory-context.spec.ts:34` — 世界书、时间、引用、图片与记忆共存于实际请求 gemini | legacy-prompt-contract | Error: expect(received).toContain(expected) // indexOf; Expected substring: "引用回复" |
| `tests/memory-context.spec.ts:35` — 实际上下文关键设定和当前输入优先，系统余量不足时不注入记忆 | legacy-prompt-contract | Error: expect(received).toBeLessThanOrEqual(expected) |
| `tests/memory-integrity.spec.ts:30` — 预算边界不截断单条 JSON 事实，数据库原始记忆与版本不变 | legacy-prompt-contract | Error: expect(received).toBe(expected) // Object.is equality; Expected: "今天去上班"; Received: "</shortTermMemory>" |
| `tests/request-diagnostics.spec.ts:21` — 世界书触发、重复内容、插入角色/位置、跳过原因及预算可追踪，不自动去重或改写 | legacy-prompt-contract | Error: expect(received).toHaveLength(expected); Expected length: 4; Received length: 5 |
| `tests/request-diagnostics.spec.ts:41` — 最终Provider角色变换及一次旧式role降级可观察；无额外重试、Key/URL/模型/错误正文不进入日志 | legacy-prompt-contract | Error: expect(received).toMatchObject(expected) |

17 old prompt-contract assertions, two history restoration failures, and four old desktop-entry failures remain. The four lore tests never reached their later CRUD/migration assertions: they click Settings on desktop page one, where it is moved away by the existing desktop pagination. The new actual page-two CRUD/export acceptance passes; this does not turn all four old tests into passes. This round did not rerun those four on main.

The prior controlled-load main evidence specifically covers the 10,000-message history assertion. The 5,000-message failure has not received a separate main comparison here; new performance impact is not conclusively excluded. Neither historical failure is hidden or fixed by this persona/lore task.


Older assertions demanding a single fixed system message, exact terminal utterance with no wrapper, 24,000-character budgets, old instant/secondary/compatibility gates or keyword excerpts conflict with this explicitly requested runtime. They remain visible failures. New tests assert stronger full-request content/identity/count/position contracts rather than changing those old expectations to hide the difference. Reconciliation of these CI contracts needs explicit review before merge.

The prior main/PR125 controlled-load history investigation is preserved at `/workspace/scratch/pr125-verification-20261202/report.md` (same main `2e914cc`). It demonstrated the m1 five-second restoration failure on main too. That evidence does not prove zero new performance impact, and this task does not change history/viewport/performance code.

Known verification boundaries:

- No real Gemini/paid-provider call; no true iPhone Safari/standalone PWA test.
- No full live QQ/WeChat/Supabase round trip. Existing cloud limits and integration-specific matching must not be assumed to support arbitrary new long inputs.
- No destructive backup/database migration. Existing ZIP-related regression cases are included; the entire repository's backup suite was not separately rerun. Presets use the recovery implementation's existing local storage/export mechanism; this change does not claim ZIP packaging of localStorage presets.
- Original regex execution is synchronous. Invalid syntax is tested, but pathological valid regex performance is not certified. No extra regex engine or silently restrictive regex rules were introduced.
- Existing worldbook file/import format limits remain; removal concerns request-time text/excerpt gates, not a promise of unlimited files or unlimited model capacity.
- Full Android-only feature parity and real-model semantic persona compliance are not claimed.

Therefore this remains a Draft: the native mocked-request criteria pass, but the complete legacy suite is not green and external/device acceptance is pending. No automatic main merge or production release is recommended.

## Development failures retained as evidence

Early TypeScript errors and a new fixture's incorrect database-table assumption were corrected, not counted as passes. A test harness's raw optimised-dependency import was replaced by a normal Vite-transformed TSX harness. An overlapping Playwright run lost its test-owned Vite service; it was stopped with exit 130, not reported as a passing run. Later final acceptance uses one independently owned fresh service and frozen sources. Previous partial/repeated runs do not replace the final result or inflate totals.

Local raw evidence is under `/workspace/scratch/native-*`; screenshots are `/workspace/scratch/native-preset-390.png` and `native-preset-430.png`. Only synthetic fixtures were used. The source report/result summary is committed; raw local logs are not represented as GitHub Actions results.

## 实际文件清单

```text
docs/native-prompt-runtime-audit-20261203.md
docs/native-prompt-runtime-results-20261203.json
licenses/Float-AGPL-3.0.txt
licenses/Float-NOTICE.md
src/CharacterManager.tsx
src/Chat.tsx
src/ChatManagement.tsx
src/ChatPresetEditor.tsx
src/Lorebooks.tsx
src/builtinChatPreset.ts
src/characterClock.ts
src/chatContext.ts
src/chatPresetPersistence.ts
src/chatPresetStorage.ts
src/chatPresets.ts
src/chatProvider.ts
src/chatRequestDiagnostics.ts
src/chatService.ts
src/chatTypes.ts
src/loreDiagnostics.ts
src/loreEngine.ts
src/loreRegex.ts
src/loreRegexWorker.ts
src/memoryContext.ts
src/presetFeatureTags.ts
src/proactiveMessages.ts
src/promptAssembler.ts
src/promptMacros.ts
src/promptTags.ts
src/promptTime.ts
src/promptTimeSettings.ts
src/promptTypes.ts
tests/native-preset-addons.spec.ts
tests/native-preset-request.spec.ts
tests/native-preset-ui.spec.ts
tests/nativePresetHarness.tsx
```
