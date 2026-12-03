# PR #127 最终验收（2026-12-03）

## 范围与结论

基线 main `2e914cc5a013729631b507cdb410281b530b3d20`；本轮开始 HEAD `5154028ccdb5867035287f3347540c26ce4d0892`。本轮不重新迁移、不改运行时源代码；只更新因明确的融合需求失效的测试契约、修复旧测试导航，并新增相同数据的性能验收。main、Production、PR #125/#126 未修改。

**完整主回归 322 通过 + 独立历史专项 12 通过 = 334 个独立用例通过，0 失败、0 跳过。另新增 1 个性能用例通过，独立用例共 335 个；两版各 3 次性能/引用重复测量不重复累加。融合专项 39 项均包含在 334 项中。TypeScript 与 Production build 均退出 0。** 机器可读结果见 `native-prompt-runtime-results-20261203.json`。模拟模型 HTTP 与真实模型、模拟 iPhone 视口与真实 iPhone 严格区分。

## 原 23 项失败逐项归因

main 未修改原测试：19 通过、4 失败，退出码 1。原 17 项旧契约在 main 通过，但与已经明确要求的原版预设消息分块、完整世界书和统一触发规则冲突。4 项世界书入口在 main 同样失败。2 项历史引用在本轮 main 对照通过，5,000 条两边各三轮均通过，保留 5 秒断言。

更新没有删测试或跳过检查：所有原测试仍执行；取消的是已明确废弃的契约（单一 system、固定 24k 字符门槛、二级触发/裁剪），替换成完整内容、精确注入次数、身份隔离、作用域与原文/数据库不变的功能断言。原始失败清单和断言保存在结果 JSON 的历史证据中。

| 原失败 | 归因与处理 |
|---|---|
| chat-context 请求隔离 OpenAI | 不再假定所有 system 内容位于 messages[0]；检查所有实际 system 内容、每个会话记忆和排他隔离 |
| chat-context 请求隔离 Gemini | 最后 part 可为原版历史 XML 的闭合标记；检查最后实际玩家正文且只出现一次 |
| chat-context 固定旧请求数组 | 多 system 包装和 Marker 顺序是新契约；保留 Story 配置变化前后结果完全相等、人设一次和历史角色/正文精确匹配 |
| history 5,000 | 原断言不改；main/PR 串行重复各 3 次通过；原失败现场负载无法完全重现，不宣称修复了历史性能 |
| history 10,000 | 原断言不改；本轮 main 原失败用例对照通过，PR 完整历史集单独执行 |
| Daily 篇幅请求 | 检查完整 system 集及完整当前行动，保留不添加额外写作约束的检查 |
| Daily 接近 24k | 旧固定字符上限废弃；检查完整人设一次和完整玩家输入 |
| lore 即时/历史/AI 开关 | 原版统一最近 10 条扫描；旧字段继续保存但不再增加激活门槛；检查启停/命中/未命中 |
| lore 辅助/兼容/字符预算 | 不恢复原版没有的门槛；概率 0/100、禁用、元数据和诊断仍检查 |
| lore 多 system 请求 | 汇集实际 system 内容，保持角色与世界排他性和数据库不变 |
| lore 常驻优先/预算 | 原版按优先级排序；完整保留常驻及命中正文，不按旧 charBudget 静默丢弃 |
| lore 长文片段检索 | 正文裁片已按需求退役；现在严格相等完整原文，而非只断言片段存在 |
| lore CRUD 入口 | main 已有分页导致设置入口位于第二页；按真实页面导航，执行原 CRUD/启停/导出/重载/删除断言 |
| lore 激活隔离入口 | 同上；检查原版统一激活及世界排他性 |
| lore ST/Native 入口 | 同上；导入、未知字段、失败保护和往返断言保留 |
| lore 旧数据库事务入口 | 同上；执行旧表保留和失败事务无半本世界书原断言 |
| memory 请求隔离 OpenAI | 汇集实际 system；保留完整记忆/角色/世界排他性 |
| memory 多能力 OpenAI | 原版引用包装，仍精确检查原引用正文、图片、时间、世界书、记忆及存储不变 |
| memory 多能力 Gemini | 同上，检查实际 Gemini 请求 |
| memory 旧 system 余量 | 旧共享 24k 门槛退役；改用 48k 人设完整一次、独立记忆 Token 预算整条省略且不截断、当前输入完整和存储不变 |
| memory-integrity JSON 边界 | 只替换末尾玩家正文定位；不修改事实完整性、Token 预算、数据库和版本断言 |
| diagnostics 旧预算 | 不再伪报已退役字符预算；检查 5 个完整正文来源、重复来源、位置/深度/排他性与脱敏 |
| diagnostics role 降级 | 多 system 使消息数改变；检查原消息逐条同数映射 user、最多两次请求和脱敏 |

分类：17 项旧契约更新；4 项基线测试导航修复；2 项历史超时保留原断言复验。本轮未确认 PR 新增运行时功能缺陷，因此不为制造提交改动业务代码。

## 实际最终 HTTP 验收

使用现有 IndexedDB 人物卡、会话、世界关联、世界书、记忆以及旧预设存储。通过 `chatService.sendMessage` 和现有 Provider，拦截并检查真正发出的 HTTP body。涵盖长人设、修改后更新、切换角色与会话、Daily/World、Marker 关闭/缺失/重复/顺序、宏和深度、多个世界书关键词/正则/常驻/概率/禁用、核心长期记忆与历史并存，以及旧数据读取。

关闭 Marker 时不偷偷注入，不复制人设到预设，不使用第二条组装链。PR #125 的会话错配停止请求保护继续验证。输出模型上下文能力与语义服从度仍需真实服务商人工验收；没有调用付费 API。

## 同环境性能

Node v24.19.0 / npm 11.9.0；同一依赖、Chromium iPhone 13 视口、5,000 条合成旧消息、相同长人设与 4 本常驻世界书。相同测试文件 SHA-256 `a1a7433be8efd210a2018a6611ae38d799b9a3fffbe84e156e9c716e9f5576ef`。两版串行独立运行，各 3 轮；期间不构建、不运行其他测试、不编辑源码。

| 中位数 ms | main | PR #127 |
|---|---:|---:|
| 点击角色到标题显示 | 68 | 62 |
| 点击角色到真实气泡 | 130 | 129 |
| 首次输入 | 19 | 18 |
| 连续输入 | 20 | 32 |
| 发送玩家气泡可见 | 419 | 409 |
| 模拟 AI 回复可见 | 1768 | 1773 |
| 人设+4 本世界书组装（9 次调用） | 9.4 | 7.6 |
| 上滑分页 | 130 | 128 |
| 原历史引用定位 | 469 | 899 |
| 观测到的长任务总时长 | 0 | 0 |

引用原始值 main 485/449/469 ms，PR 899/908/457 ms；PR 本次较慢，不能隐去。计时包含 Playwright 等待/重试轮询及浏览器调度，样本不足以证明因果性退化；历史组件、索引/分页/定位运行代码本 PR 没有更改。两版均通过相同 5 秒业务断言，未据此调整无关性能代码。输入差异 12ms 也如实保留；0 长任务只指这一观测窗口内无 >=50ms 条目，不代表所有设备没有阻塞。回复含模拟 API 与 UI 调度，不是远程服务商延迟。完整原始值与分支/删除/回收计时见结果 JSON。

最初性能夹具出现第二次请求，已确定来自 main 既有私人记录自动生成（不同 system，非重复聊天）。夹具使用现有 `saveNoteSchedule({mode:'important',...})` 避免无关自动日记，把性能测试限制为一次真实聊天发送；保留单次 HTTP 数量断言，没有过滤或隐藏额外聊天请求。早期失败/中止和重叠运行不计入有效性能结果。

## 修改文件

7 个既有测试文件、`tests/nativeRequestAssertions.ts`（协议等价的 system/当前行动断言）、`tests/native-acceptance-performance.spec.ts`、验收报告及结果 JSON。没有运行时源代码修改、数据迁移、生产配置或用户数据操作。

## 尚未验证

真实 Gemini/OpenAI 服务商、用户实际模型容量、真实 iPhone Safari/PWA 键盘与滚动均未验证；没有消耗付费模型。原历史定位在压力环境下仍有已知偶发风险，本轮不扩展修复范围。构建保留大 chunk 提示，不是构建错误。是否合并由用户决定，PR 保持 Draft。

## 可复现命令与退出码

- main 原失败集：`npx playwright test tests/chat-context-regression.spec.ts tests/chat-history-window.spec.ts tests/daily-reply-integrity.spec.ts tests/lore-trigger.spec.ts tests/lore.spec.ts tests/memory-context.spec.ts tests/memory-integrity.spec.ts tests/request-diagnostics.spec.ts --workers=4 --grep '<原23项完整测试名称正则>'`，19 通过 / 4 失败，退出 1。失败是 Settings 桌面第 2 页旧入口。
- 两版性能：`npx playwright test tests/native-acceptance-performance.spec.ts tests/chat-history-window.spec.ts --grep '相同5000|历史旧引用、复杂CSS、编辑删除与分支返回 5000' --repeat-each=3 --workers=1`，各 6 次执行通过，退出 0；不作为 12 个独立功能用例累计。
- 集中复测：`npx playwright test tests/chat-context-regression.spec.ts tests/daily-reply-integrity.spec.ts tests/memory-context.spec.ts tests/memory-integrity.spec.ts tests/lore-trigger.spec.ts tests/lore.spec.ts tests/request-diagnostics.spec.ts --workers=4`，57 通过，退出 0；这 57 项是完整回归子集，不重复累加。
- 完整主回归：`npm run test:chat-regression -- tests/native-preset-request.spec.ts tests/native-preset-ui.spec.ts tests/native-preset-addons.spec.ts tests/proactive-chat.spec.ts tests/lore.spec.ts --grep-invert '历史旧引用|chat-history-window' --workers=4 --reporter=list,json`。
- 独立历史回归：`npx playwright test tests/chat-history-window.spec.ts --workers=1 --reporter=list,json`。分组只是避免并发性能干扰；12 项历史用例全部执行，未 skip。
- `npm run typecheck`：退出 0。
- `npm run build`：退出 0，实际执行 `tsc -b && vite build`。

## 合并条件

本轮自动化、构建及最终模拟 HTTP 检查无阻断失败，技术上可进入合并评审。PR 保持 Draft，不自动合并。仍建议用户先在最新 Preview 验收真实 Gemini 与真实 iPhone，尤其历史引用速度和键盘/滚动；这些项目不属于已通过的自动化结果。
