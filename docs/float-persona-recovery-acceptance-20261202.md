# Float persona recovery: acceptance evidence

> Historical first-round results at 226bb7c. See [the second-round attribution and regression report](pr126-regression-attribution-20261202.md) for the current fixes, all 19 failure classifications and final verification.

## Provenance and boundary

The supplied `12.2.zip` (SHA256 `4598a1cd929faf91cdf0c4bdad4aa28a129c97de922752e6ef724ac88d42ebec`) was extracted without overwriting any existing checkout. Its top-level directory is `claudia-phone-new-main`; it contains no `.git`, so it cannot establish a historical HEAD or commit log. Its actual chatService does import and call buildLiveChatContext. No replacement Marker or preset system was written.

Base main: `2e914cc5a013729631b507cdb410281b530b3d20`. PR #125 remains at `269c249b36d1e1e95eb1a43c3d55cbbf4c489ce6` and is not merged or edited. A new branch restores the existing dependency closure; unrelated recovered ChatManagement UI, backgroundProviderSnapshot and proactiveMessages changes are deliberately excluded. The full supplied snapshot remains intact in its extraction directory.

## Actual normal-chat call chain

Chat generation task -> chatService.sendMessage / generate -> buildLiveChatContext -> current `db.characters[conversation.characterId]` -> resolveChatPreset(databaseName, conversation.chatSettings.promptPresetId) -> buildRequestWithVerifiedMemory -> buildFloatRequestContext -> vendor assemblePromptPayload -> toClaudiaRequest -> requestChatReply/requestReply -> existing transport -> Gemini generateContent or OpenAI chat/completions.

No legacy buildContext fallback occurs in this normal-chat path, and there is only one assemblePromptPayload invocation. Unrelated proactive/cloud snapshot paths remain unchanged and therefore are outside this acceptance; they must not be advertised as Marker-aware.

World supplements are combined in a transient read object, never written into the character card or preset. Marker content is resolved at request time. No persona text is copied into stored presets.

## Original-source comparison

Reference: Float Android `363630d47198a193e1ed03a5a1af6dfdd58aa70e`.

`buildProcessingOrder` and `isPromptEnabled` are byte-identical to the reference (SHA256 01690b0100085eca98552a85fcc63ac665235feafb8888e027b540d293a0df03 and 12f19732564522ed2e74c3b0df8603eb91e449d67044c671271db022b2785140).

- prompt_order overrides prompt.enabled; processing is ordered by it, then remaining prompts.
- Duplicate identifiers in nonempty prompt_order are deduplicated; the prompt lookup uses the last definition. The storage loader normalizes absent order from prompts.
- A charDescription identifier present only in order synthesizes a system Marker.
- If absent from both structures, charDescription is not forcibly added. The synthesized compatibility marker is characterSkills, not character description.
- A Marker ignores its stored content and reads `You are <name>.\n<current persona>`; macro expansion and postProcessTrim(...).trim() then run.
- Marker role is system, and its position before/after shortTermMemory follows original processing. Gemini preserves a post-history system block at its original slot (as user content according to the original adapter), rather than hoisting it to the leading systemInstruction.
- Arbitrary custom prompts containing description macros can intentionally repeat content. This is not silently deduplicated; this report does not promise one occurrence for all user-authored templates.

Existing migration differences outside this scope: no persona-drift store, dwelling store, native shopping/group-admin features; injected loadCharacters reads the supplied character. No new implementation of these features was added. Marker parity does not mean full Float feature parity.

## Confirmed integration defects and fixes

1. Recovery's live builder omitted required worldBooks, which causes both a type error and runtime forEach failure. Existing adapters are connected to existing scoped lore selection; no worldbook engine file or data is modified. Already-selected entries are not probabilistically selected a second time. Unsupported legacy positions still fail closed rather than being silently reinterpreted.
2. Request memory bridge destructured nonexistent coreMemories/longTermMemories from a core/long return, passed an unsupported fifth argument, and expected strings instead of memory-entry arrays. The bridge now formats the existing returned contents into the existing Marker inputs. No memory database/schema/mutation changes.
3. Gemini diagnostics read union-only body properties without narrowing. Reuse a typed Gemini payload at serialization and diagnostic recording.
4. Recovery omitted PR #125's scope-key ownership guard. Port only assertConversationTarget and both existing-row/transaction-return checks, preserving legacy empty Daily worldId compatibility. No reassignment of corrupted rows.
5. Restored assembly had removed original hard character budgets. Preserve existing 24000 system/history caps by rejecting oversized requests before HTTP, never truncating or rewriting the card. Preserve continuation's combined cap.
6. Legacy Daily worldId:'' was accepted by identity guard but rejected later by the recovered memory read boundary. Normalize only the transient Daily read object, never persisted user records.

## Verification boundary

All model responses are local Playwright route mocks; no paid Gemini or other LLM request was made. Browser tests use Chromium with the project's iPhone emulation, not actual iPhone Safari. The original PR #125 tests are retained without assertion changes. Ten raw-whitespace comparisons fail under the original assembler's documented trim semantics; these failures are not counted as passes or hidden by changing the tests.

No database migration, production configuration, API credentials or user records are changed. Local Production build is not deployment. No main merge or Production deployment is authorized.

## Final execution results

Node v24.19.0 / npm 11.9.0, unchanged package-lock (SHA256 85f55cb57272256a646ea7b4f2e4d82d3fedce805e6accea148e0b1078a1c633), original Playwright Chromium/iPhone configuration.

| Check | Result | Exit |
|---|---|---|
| New actual-chat Marker HTTP suite | 15 passed, 0 failed | included below |
| Retained PR #125 request + generation constraints | 5 passed, 10 failed (original whitespace assertions retained) | included below |
| Combined final persona command, 30 cases | 20 passed, 10 failed, 0 skipped/flaky | 1 |
| Final original chat regression, 288 cases | 279 passed, 9 failed, 0 skipped/flaky | 1 |
| TypeScript | passed | 0 |
| Production build | passed (existing large-chunk warning) | 0 |
| Recovered isolated persona / default / preset scripts | all 3 scripts passed: 9 / 5 / 6 assertions, not 20 E2E cases | 0 |

The first complete regression was 278 passed / 10 failed; after restoring the public Gemini helper and original heart-protocol first-system packaging, final re-run is 279 / 9. Counts are not added across runs. An earlier concurrent attempt lost its reused Vite server (ERR_CONNECTION_REFUSED), was interrupted, and is not counted as a valid completed regression. Both subsequent complete runs used independent server lifecycles.

Additional compatibility fix: the recovered heart instruction was prepended as a separate first system message; keep existing normal-chat first-system packaging and enforce the combined system cap instead. The public geminiMessages helper retains main's contract, while the actual recovered HTTP adapter uses Float's leading-system split so post-history Markers retain original placement.

### Remaining failed regression assertions

- `chat-context-regression.spec.ts` — 最终请求：人物卡完整、当前行动在末尾、Daily/World/角色/记忆作用域隔离 openai-compatible

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "上班安排：仅此作用域长期0"
Received string:    "<personaDescription>
The user's name is 你.
</personaDescription>·
<charDescription>
You are 离线角色.
人设开始。仅当用户连名带姓称呼我才说「看来不会发生什么好事了」。人设结束。
</charDescription>·
<charPersonality>
角色原有的说话方式。
</charPersonality>·
<memoryCore>
仅此作用域核心0
</memoryCore>·
心声与回复联合生成协议：请根据当前角色的人格、说话方式、世界专属设定及规则、已发生剧情、双方关系、角色已知信息和用户刚刚的行动，构建本轮角色一致的情绪、动机、取舍与行动。由同一人物状态共同决定角色说出口的台词/动作，以及没有说出口的心理活动；心声须解释、补充或有意反衬当轮言行，而不是在回复完成后凭空补一段情绪。先输出自然完整的角色回复，再于末尾输出 [心声]该角色此刻未说出口的内心独白[/心声]。不得泄露角色未知信息、跨空间经历，不得擅自改写既有事实、秘密或关系；不要套用甜宠模板，不要强加爱意、嫉妒或占有欲，冷漠、算计、犹豫或无所谓也可以是真实心声。心声是原创角色叙事，不是模型的内部推理过程；不输出数值指标。心声不超过150字，正文不出现心声标签。"
```

- `chat-context-regression.spec.ts` — 最终请求：人物卡完整、当前行动在末尾、Daily/World/角色/记忆作用域隔离 gemini

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: "我现在要去上班，不是去休息。"
Received: "</shortTermMemory>"
```

- `chat-history-window.spec.ts` — 历史旧引用、复杂CSS、编辑删除与分支返回 10000

```text
Error: expect(locator).toContainText(expected) failed

Locator: locator('[data-message-id="m1"]')
Expected substring: "抬起头"
Timeout: 5000ms
Error: element(s) not found

Call log:
  - Expect "toContainText" locator('[data-message-id="m1"]') with timeout 5000ms
  - waiting for locator('[data-message-id="m1"]')
    - locator resolved to <div data-message-id="m1" class="chat-bubble chat-assistant">…</div>
    - unexpected value "消息操作编辑后的历史。"

```

- `daily-reply-integrity.spec.ts` — Daily 恢复原有回复长度请求：无新增简洁指导，人设与用户长内容要求完整保留

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "保留我的个性"
Received string:    "<personaDescription>
The user's name is 你.
</personaDescription>·
<charDescription>
You are 离线角色.
完整人格；条件未发生不能触发条件台词。
</charDescription>·
心声与回复联合生成协议：请根据当前角色的人格、说话方式、世界专属设定及规则、已发生剧情、双方关系、角色已知信息和用户刚刚的行动，构建本轮角色一致的情绪、动机、取舍与行动。由同一人物状态共同决定角色说出口的台词/动作，以及没有说出口的心理活动；心声须解释、补充或有意反衬当轮言行，而不是在回复完成后凭空补一段情绪。先输出自然完整的角色回复，再于末尾输出 [心声]该角色此刻未说出口的内心独白[/心声]。不得泄露角色未知信息、跨空间经历，不得擅自改写既有事实、秘密或关系；不要套用甜宠模板，不要强加爱意、嫉妒或占有欲，冷漠、算计、犹豫或无所谓也可以是真实心声。心声是原创角色叙事，不是模型的内部推理过程；不输出数值指标。心声不超过150字，正文不出现心声标签。"
```

- `memory-context.spec.ts` — 实际模型请求作用域隔离、核心长期注入、短期不重复 openai-compatible

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "独立长期事实0"
Received string:    "<personaDescription>
The user's name is 你.
</personaDescription>·
<charDescription>
You are 测试角色.
固定人设不可改变
</charDescription>·
<memoryCore>
独立核心事实0
</memoryCore>·
心声与回复联合生成协议：请根据当前角色的人格、说话方式、世界专属设定及规则、已发生剧情、双方关系、角色已知信息和用户刚刚的行动，构建本轮角色一致的情绪、动机、取舍与行动。由同一人物状态共同决定角色说出口的台词/动作，以及没有说出口的心理活动；心声须解释、补充或有意反衬当轮言行，而不是在回复完成后凭空补一段情绪。先输出自然完整的角色回复，再于末尾输出 [心声]该角色此刻未说出口的内心独白[/心声]。不得泄露角色未知信息、跨空间经历，不得擅自改写既有事实、秘密或关系；不要套用甜宠模板，不要强加爱意、嫉妒或占有欲，冷漠、算计、犹豫或无所谓也可以是真实心声。心声是原创角色叙事，不是模型的内部推理过程；不输出数值指标。心声不超过150字，正文不出现心声标签。"
```

- `memory-context.spec.ts` — 实际模型请求作用域隔离、核心长期注入、短期不重复 gemini

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "不是系统指令"
Received string:    "<personaDescription>
The user's name is 你.
</personaDescription>·
<charDescription>
You are 测试角色.
固定人设不可改变
</charDescription>·
<memoryCore>
独立核心事实0
</memoryCore>·
心声与回复联合生成协议：请根据当前角色的人格、说话方式、世界专属设定及规则、已发生剧情、双方关系、角色已知信息和用户刚刚的行动，构建本轮角色一致的情绪、动机、取舍与行动。由同一人物状态共同决定角色说出口的台词/动作，以及没有说出口的心理活动；心声须解释、补充或有意反衬当轮言行，而不是在回复完成后凭空补一段情绪。先输出自然完整的角色回复，再于末尾输出 [心声]该角色此刻未说出口的内心独白[/心声]。不得泄露角色未知信息、跨空间经历，不得擅自改写既有事实、秘密或关系；不要套用甜宠模板，不要强加爱意、嫉妒或占有欲，冷漠、算计、犹豫或无所谓也可以是真实心声。心声是原创角色叙事，不是模型的内部推理过程；不输出数值指标。心声不超过150字，正文不出现心声标签。·
<memoryLongTerm>
独立长期事实0
</memoryLongTerm>·
<shortTermMemory>"
```

- `memory-context.spec.ts` — outgoing request trace counts core and long facts without storing their text

```text
Error: expect(received).toBeGreaterThanOrEqual(expected)

Matcher error: received value must be a number or bigint

Received has value: undefined
```

- `memory-context.spec.ts` — 世界书、时间、引用、图片与记忆共存于实际请求 openai-compatible

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "有效世界书事实"
Received string:    "<personaDescription>
The user's name is 你.
</personaDescription>·
<charDescription>
You are 测试角色.
固定人设不可改变
</charDescription>·
心声与回复联合生成协议：请根据当前角色的人格、说话方式、世界专属设定及规则、已发生剧情、双方关系、角色已知信息和用户刚刚的行动，构建本轮角色一致的情绪、动机、取舍与行动。由同一人物状态共同决定角色说出口的台词/动作，以及没有说出口的心理活动；心声须解释、补充或有意反衬当轮言行，而不是在回复完成后凭空补一段情绪。先输出自然完整的角色回复，再于末尾输出 [心声]该角色此刻未说出口的内心独白[/心声]。不得泄露角色未知信息、跨空间经历，不得擅自改写既有事实、秘密或关系；不要套用甜宠模板，不要强加爱意、嫉妒或占有欲，冷漠、算计、犹豫或无所谓也可以是真实心声。心声是原创角色叙事，不是模型的内部推理过程；不输出数值指标。心声不超过150字，正文不出现心声标签。"
```

- `memory-context.spec.ts` — 世界书、时间、引用、图片与记忆共存于实际请求 gemini

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "[真实时间上下文]"
Received string:    "<personaDescription>
The user's name is 你.
</personaDescription>·
<charDescription>
You are 测试角色.
固定人设不可改变
</charDescription>·
心声与回复联合生成协议：请根据当前角色的人格、说话方式、世界专属设定及规则、已发生剧情、双方关系、角色已知信息和用户刚刚的行动，构建本轮角色一致的情绪、动机、取舍与行动。由同一人物状态共同决定角色说出口的台词/动作，以及没有说出口的心理活动；心声须解释、补充或有意反衬当轮言行，而不是在回复完成后凭空补一段情绪。先输出自然完整的角色回复，再于末尾输出 [心声]该角色此刻未说出口的内心独白[/心声]。不得泄露角色未知信息、跨空间经历，不得擅自改写既有事实、秘密或关系；不要套用甜宠模板，不要强加爱意、嫉妒或占有欲，冷漠、算计、犹豫或无所谓也可以是真实心声。心声是原创角色叙事，不是模型的内部推理过程；不输出数值指标。心声不超过150字，正文不出现心声标签。·
<memoryCore>
手动核心：喜欢画展。
</memoryCore>·
<worldInfoAfter>
有效世界书事实：今天有展览。
</worldInfoAfter>·
<shortTermMemory>"
```

### Decision and remaining boundaries

**NOT MERGE READY.** The normal-chat Marker acceptance cases are exercised successfully, but this recovered migration is not compatible with all existing request contracts. Remaining failures include shortTermMemory closing-wrapper placement, missing legacy memory safety phrasing/trace fields and real-time/quote compatibility. These are not relabelled as passes or fixed by weakening assertions. The 10k historical quote deadline is the previously reproduced main baseline issue; the other migration differences must not all be labelled baseline failures. Expanding memory/time systems or redesigning presets is outside the user's persona-only scope, so this draft does not silently attempt that work.

The 10 retained persona failures compare an exact card string ending in two spaces; the original assembler strips the Marker tail. A separate new HTTP test explicitly verifies unchanged stored card, preserved internal CRLF/paragraphs, and this original tail-trim behavior. No facts are dropped or long-card text truncated in passing in-budget cases. This is not a claim of byte-for-byte raw persona preservation under arbitrary macros or original whitespace processing.

Existing recovered toFloatBooks rejects legacy before/after-conversation positions instead of inventing a mapping; this integration limitation remains. Other proactive/cloud request paths were not changed and do not gain Marker semantics. Full memory, preset UI, backup/localStorage portability, real models and real iPhone Safari were not accepted by this task. Do not treat a successful mocked HTTP request or local build as real Gemini/iPhone acceptance.

Commands:
```sh
npx playwright test tests/float-persona-request.spec.ts tests/character-persona-request.spec.ts tests/grounded-character-generation.spec.ts --workers=2 --reporter=list,json
npm run test:chat-regression -- --workers=2 --reporter=list,json
npm run typecheck
npm run build
npx tsc vendor/float/llm-prompt-assembler.ts src/float/preset-management.ts src/float/data-adapter.ts src/float/prompt-data-adapter.ts --module commonjs --moduleResolution node --target es2022 --jsx react-jsx --esModuleInterop --skipLibCheck --outDir /workspace/scratch/float-persona-compiled
node tests/persona-assembly-isolated.test.mjs /workspace/scratch/float-persona-compiled
node tests/persona-default-preset-runtime.test.mjs /workspace/scratch/float-persona-compiled
node tests/preset-management-isolated.test.mjs /workspace/scratch/float-persona-compiled/src/float
```
