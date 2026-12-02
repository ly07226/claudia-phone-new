# 角色人设读取与实际请求审计（2026-12-02）

## 基线与验收边界

仓库 `ly07226/claudia-phone-new`，从执行时最新 `origin/main` **2e914cc5a013729631b507cdb410281b530b3d20** 创建全新分支 `fix/character-persona-injection-20261202`，没有复用旧迁移分支的运行代码。原 main 工作区和其他 worktree 的未提交成果不动。

**当前 main 不存在聊天预设/Marker 实现。** `src/store.ts` 没有 presets 表，Conversation/Character 没有聊天 preset 选择字段，实际入口不调用 `assemblePromptPayload`/`loadPresets`/`charDescription`。主题颜色 preset 与游戏预设不属于聊天提示词预设。

因此本次不能证明「启用/关闭角色描述 Marker」「自定义与默认预设」「重复/缺失 Marker」在 Claudia 可用，也不能在禁止移植/重建组装器、增加设置/字段的约束下新造该依赖。已向用户说明并询问含相关实现的正确提交/分支。此报告不将这些项目记为测试通过，不宣称完成完整 Float Marker 验收。

## 实际调用链

以下位置按本分支记录（可用函数名定位，不依赖行号长期稳定）：

1. `src/Chat.tsx` `runGeneration`（556起）：捕获当前会话ID和时间线路径，605附近调用 `startGenerationTask`。角色列表的 `open` 通过 `getConversation(characterId, worldId)` 取得会话。
2. `src/generationTasks.ts:41` `startGenerationTask`：任务按会话ID绑定；闭包使用该会话调用 `sendMessage`/`regenerateMessage`，不是完成时重读UI选中的角色。
3. `src/chatService.ts` `getConversation`：按 `[characterId, mode, worldId]` 的JSON scopeKey查询；`generate`在写事务中重新获取会话记录。`resolveApi`从会话/人物卡绑定及默认配置读取现有API。
4. `src/chatContext.ts:25` `buildContext`：直接 `db.characters.get(conversation.characterId)`，人物正文唯一字段为 `Character.persona`，风格来自 `speakingStyle`；不从React角色缓存或预设读取正文。世界模式按 `[worldId+characterId]` 获取 `worldProfiles.setting` 作为另一个明确标注的补充，基础卡不替换。
5. `src/CharacterManager.tsx` `openEditor`/保存（47、192附近）：编辑回显和保存 `persona` 原文，只有名称trim；数据库结构在 `src/store.ts:39` `Character`。未发现有依据的旧版 description→persona 迁移契约，不擅自加入新字段别名。
6. `buildContext`先构造包含完整persona的system，再调用原有 `injectLore`（`src/loreEngine.ts:159`），之后追加预算内记忆/历史召回/时间等。此链路未使用人设slice或替换为历史。
7. `chatService.generate` 调用 `requestChatReply`（Daily）或 `requestReply`（World）。原有心声指令仅在首条system有空间时追加，不修改人设文本。
8. `src/chatProvider.ts` `requestReplyTransport`：Gemini/自定义Gemini将所有system消息合并为 `systemInstruction.parts[0].text`，其他正文进入 `contents`；OpenAI/openai-compatible/OpenRouter/自定义openai-chat使用 `openaiMessages` 保留消息角色和正文，再由 `transport.send` 真正发送HTTP POST。测试在此HTTP边界截获完整请求，不仅调用人物卡读取函数。

现有兼容行为：OpenAI类服务在400/422明确拒绝消息role时可重发一次兼容请求，原system文字带标签降级到user；这是现有协议兼容，不代表人设原文丢失，本次未改动。

## Float Android 参考核对

公开可读取的Android源码：`cxk080/float-android111`，SHA **363630d47198a193e1ed03a5a1af6dfdd58aa70e**。该项目说明基于 `xiaolongbao0709/ai-virtual-phone`；用户未提供专属原版提交，不将其他网页/Harmony迁移分支冒充此参考。只读源码，没有把其大型组装器复制进本项目。

- `lib/chat-engine.ts:1853`：选择当前API槽位绑定的preset，找不到时选择builtIn；不是简单把所有默认与自定义预设同时拼上。随后调用 `assemblePromptPayload`。
- `lib/builtin-preset.ts:176`：`identifier: charDescription`、`marker:true`、默认system、空content；正文不保存在预设。
- `lib/llm-prompt-assembler.ts:489` `getMarkerContent`：动态读取 `character.persona`，与角色名构成描述；原版另外有人格漂移层，本次不移植。
- `buildProcessingOrder`（340起）：无非空prompt_order时按prompts原顺序；有顺序时按identifier映射和seen去重，再追加未见条目。prompt_order提到但prompts缺失的条目会生成空内容synthetic marker；两处都缺失的charDescription不会强制补入（SYNTHESIZED_MARKERS仅characterSkills）。
- `isPromptEnabled`（407起）：prompt_order里的enabled优先，否则使用prompt.enabled；关闭就跳过，没有强制人设兜底。
- 857起marker分支：读取内容、宏展开、原版trim、XML包装，作为system block按历史分界前/后的depth/order注入；不能把Marker的UI role或注入位置想当然等同于普通文本prompt。
- 重复的原版边界：有prompt_order时identifier去重且Map取prompts中最后同名项；无prompt_order时直接遍历prompts，重复条目可能重复注入。未擅自把原版所有情况都描述为自动去重，也未添加自创规则。

原版链接：
- https://github.com/cxk080/float-android111/blob/363630d47198a193e1ed03a5a1af6dfdd58aa70e/lib/llm-prompt-assembler.ts
- https://github.com/cxk080/float-android111/blob/363630d47198a193e1ed03a5a1af6dfdd58aa70e/lib/builtin-preset.ts
- https://github.com/cxk080/float-android111/blob/363630d47198a193e1ed03a5a1af6dfdd58aa70e/lib/chat-engine.ts

## 已确认问题与最小修复

`getConversation` 原先把scopeKey索引命中当成身份正确。构造scopeKey属于A/daily而记录characterId为B，实际 `getConversation('a') → sendMessage` 的Gemini HTTP请求会包含B人设；mode/worldId与scopeKey不一致时也可使用错误世界上下文。基线确实截获错误请求，非猜测。

修改仅 `src/chatService.ts`：增加 `assertConversationTarget`，在已有记录返回和创建事务的二次查询中核对characterId、mode和规范化worldId。没有新扫描、字段、设置或持久化结构。失败时不读其他人物卡、不发API、不改写错配记录或历史。旧Daily空字符串worldId仍接受，不进行破坏性修复。

第三个基线异常（Daily记录带worldId）原本已被时间线挡住，没有发API；不能将其说成已发生泄漏。本次让其在会话选取处更早明确报错。

此缺口只有关联记录确实不一致时才触发，**未证明是用户普通有效存档中人设偶尔失效的唯一原因**。损坏关联不能在不知道真实归属时自动重分配或覆盖，故安全拒绝而不擅自迁移。

## 预算与完整性

- 正常人物卡的persona没有静默截断，原段落和CRLF在JSON解码后的实际请求中保留。
- 保持原有 systemChars=24000（人设、风格、世界、原有约束等合计）和historyMessages=30/historyChars=24000；配置过长时原有预检明确拒绝，不发模型请求，已保存用户输入和卡片完整保留。
- 记忆/世界书按剩余预算加入，不用缩短人设换空间；本次不改预算、世界书、记忆或Provider协议。
- 模型服务商自身截断、语义遵循程度不是本地构造测试能保证的，未调用真实或付费模型。

## 测试与验收矩阵

实际执行：

| 命令/组别 | 通过 | 失败 | 状态 |
|---|---:|---:|---|
| `npm ci` | — | — | exit0，原package-lock，未换构建工具 |
| `npm run typecheck` | — | — | exit0 |
| `npm run build` | — | — | exit0；现有QQ worker_threads外部化及chunk提示未隐藏 |
| 人设基线 `npx playwright test tests/character-persona-request.spec.ts --workers=2` | 10 | 3 | exit1；前两项确实发错角色/空间，第三项原本已安全拒绝但错误来源较晚 |
| 最终人设专项+原有生成约束 `npx playwright test tests/character-persona-request.spec.ts tests/grounded-character-generation.spec.ts --workers=2 --reporter=list,json` | 15 | 0 | exit0；0 skipped/0 flaky，其中14项新增人设请求测试 |
| 原命令 `npm run test:chat-regression -- --workers=2 --reporter=list,json` | 287 | 1 | exit1，288项全部执行；0 skipped/0 flaky |
| 未修改main的角色管理首项对照 | 0 | 1 | exit1，初始角色管理按钮导航超时；有trace |
| 未修改main的10k引用对照 `--repeat-each=4 --workers=2 --trace=on` | 4 | 0 | exit0；仅说明独立对照通过，不冲销完整回归失败 |

各组有重复用例，不累加为独立通过总数。专项以真实IndexedDB会话、真实sendMessage执行和网络拦截为证据，既检查HTTP请求正文，也检查人物卡未改、错配会话不变/零消息写入、超预算原消息保留和原有maxTokens不变。模型回复均为本地Mock，不调用付费模型。

完整回归失败：`tests/chat-history-window.spec.ts` 的 `历史旧引用、复杂CSS、编辑删除与分支返回 10000`，原5秒断言期待m1含“抬起头”，目标被回收到近期窗口。属于历史分支/滚动表现。精确main独立并发四次未复现，所以**归因未确认**，没有假称已证明是旧问题；按本次禁止修改性能模块的边界未修复，没有放宽断言或删除用例。

角色管理扩展首次混合运行实际为23通过、2失败、1中断、2未运行，exit130；两项失败都卡在旧桌面入口，未进入编辑表单。只对第一项实跑精确main并复现同位置失败，第二项没有单独基线验收；不能把整个文件标为通过。该失败并非人物卡内容验证失败，未擅自修改UI或旧测试。

测试日志/JSON/trace保留于执行环境 `/workspace/scratch/persona-*-20261202*`。基线Vite只将本轮唯一运行改动 `chatService.ts` 换回2e914cc原文，其他运行文件本来就未修改；没有切换/重置main或借用其他开发分支。

| 用户要求 | 当前证据 |
|---|---|
| 单角色、长人设、角色切换、不同会话 | 真实sendMessage和HTTP边界回归 |
| 世界角色基础卡+世界补充 | 两种空间分别实际发送，Daily不含世界补充 |
| 默认Marker/自定义预设/主动关闭/重复或缺失 | **阻塞：当前main没有该机制**，未假造通过 |
| 长历史、修改人物卡后重发 | 100条历史、再次读取DB后的实际请求验证 |
| 最终Gemini及其他现有适配器 | 六种已支持配置实际POST原文核对 |
| 真实模型遵循、真实iPhone | 未执行，不能用Mock代替 |

## 交付状态

只在新功能分支提交已确认的身份核对修复、测试和本报告；不合并/推送main，不部署Production，不移植预设系统。完整任务仍不达到用户要求的Marker验收标准，需要先明确含原版预设实现的真实代码基线。当前Draft PR不可视为完整人设系统已修复的发布承诺。
