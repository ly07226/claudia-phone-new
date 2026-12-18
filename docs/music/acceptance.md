# 网易云音乐接入：开发与验收报告

工作分支：`feature/netease-music`。基线：`ad642d89d331d8b9a49c760df4c511ebcc6d6d3a`。只接入原有桌面的音乐应用，未合并 main，未发布 Production。

## 实现

- 分享文案提取官方 URL，支持网页/hash/mobile 歌曲和歌单路径；短链按允许域名逐跳解析，禁止账号信息、自定义端口和任意重定向目标。
- `/api/music` 使用官方网页匿名接口：歌单详情取得完整 trackIds，再按 100 首批量取得歌曲元数据；保持原歌单次序和总数，不将第一页冒充完整导入。缺失歌曲保留有明确不可用状态的 ID，避免静默漏歌。
- 单曲、多个歌单和重复导入；重复歌单更新对应 ID，歌曲以网易云 ID 去重。用户删除歌曲同时从本地歌单移除；删除歌单保留歌曲库和独立播放队列。
- 导入先收集完整结果再用 Dexie 原子事务提交。网络失败或取消不提交半个歌单。当前导入单任务互斥，请求顺序执行，界面显示分批进度。
- 页面按需加载，歌曲按 50 首分页，图片懒加载；仅当前歌曲请求音频。运行中的播放器不属于页面组件生命周期。
- 借用现有音频保活的同一个 `HTMLAudioElement`，音乐拥有它时静音保活不得更换源。暂停、切歌、定位、顺序/随机/单曲/列表循环、音量和 Media Session。播放进度只更新音乐订阅者，不使 App/聊天随时间重绘。
- 状态保存在原有 `themes` 表的独立 `netease-music:*` 行：每首元数据一行、每歌单一行和播放状态一行。`Theme.music` 为可选类型；schema 仍是 v10，不迁移旧数据。状态含队列、当前曲目、模式、进度和音量。音频 URL 只保留内存，不保存 MP3、音频 Blob 或 Base64 至数据库。
- 刷新后恢复到暂停状态，用户再次点击才播放。进度每 5 秒、暂停/跳转/页面关闭时检查点写入；写入失败可见。临时 URL 到期错误最多自动刷新一次，持续失败停止。用户手动暂停或新选择会使旧请求失效；迟到结果不能抢回播放。

## 真实接口调查与边界

直接请求了网易云以下官方网页接口，没有使用第三方解锁服务、账号 Cookie 或付费模型：

| 能力 | 接口/结果 |
|---|---|
| 单曲详情 | `/api/song/detail/?ids=[...]`，实际 HTTP 200 |
| 完整歌单 | `/api/v6/playlist/detail?id=3778678&n=100000`，热歌榜总数 200，trackIds 200，元数据 200，缺失 0 |
| 按需播放 | `/api/song/enhance/player/url?ids=[...]&br=128000`；允许的歌曲返回完整 MP3，`expi=1200` 秒 |
| 媒体传输 | 官方 `m701.music.126.net` HTTPS URL 实际 HTTP 206 / `audio/mpeg` |
| CORS | 元数据响应没有 ACAO，使用同源 Node API；音频交给 HTMLAudioElement，未通过 JS 读取跨域音频数据 |
| 受限曲目 | 例如 ID 347230 匿名 URL 为 null；外链跳到 404 HTML，绝不把它当作音频。显示匿名权限/版权/会员/地区可能受限，不猜测唯一原因 |
| 试听 | 官方明确提供 freeTrialInfo 等标志时拒绝作为完整歌曲播放；未调用会员破解或替代音源 |
| 短链 | 受控逐跳和恶意目标测试通过；未取得可核验的真实有效短链接，真实成功场景未验收 |

这些是官网可匿名访问的网页接口，**不是稳定性或商业接入授权承诺**。正式上线前应确认平台服务条款。未接账号登录；用户在网易云 App 的会员身份不会自动传到本应用。不能承诺所有歌单曲目都有匿名播放权限。

接口不接收任意代理目标；元数据请求固定至 `music.163.com`，分享域名允许 `music.163.com/y.music.163.com/m.music.163.com/163cn.tv`；媒体仅接受实际验证的 `m<number>.music.126.net`。无 Cookie/密钥转发，GET 只读、来源检查、每实例限流、超时与有界响应。限流不是跨实例的全局 WAF，公开部署的大规模滥用仍需平台保护。单个歌曲详情批次最多 100 个 ID，歌单容量超过 50,000 首明确失败，不静默截断。

## 真实浏览器闭环（无 API/音频 mock）

在 Chromium 中通过实际音乐界面导入网易云歌曲 ID `2163210456`（两 难，加木）。官方媒体解码时长 170 秒；进度实际到 1.133 秒，暂停成功，拖动 15 秒后进入聊天继续播放至 16.823 秒，刷新后当前歌曲和 16.839 秒位置恢复且 playing=false；pageerror 0。随后真实导入热歌榜：源 200 首、本地 200 首，全部 ID 保存，缺失元数据 0。响应包含歌曲/歌单 API HTTP 200 与音频 HTTP 206。

这证明测试机可以解码官方音频并推进播放，不是人工听音验收，也不是 iPhone Safari 验收。没有使用测试 WAV 冒充真实音乐。

## 模拟自动化与性能

测试使用与真实 API 明确分开的响应夹具和合成 WAV，以确定性验证暂停、切歌、拖动、结束、循环、失效恢复和竞争处理。

- 100 / 500 / 1,000 首完整导入；来源数、存储数、分页数和批次数检查，导入过程没有音频请求。早期同机样本 227 / 286 / 423 ms（包含本地模拟接口、存储及分页操作），最多 50 行。真实网络导入速度不由该数字代表。
- 5,000 条历史、1,000 首曲库：相同输入动作播放前 53 ms、播放中 34 ms；1.3 秒观察窗内气泡 DOM 变更 0，挂载气泡 36。单次样本，不承诺所有 iPhone 的时延。
- ZIP 使用实际 createZipBackup → readBackupZip → readBackup(rehearse) → verifiedCandidate 读取隔离库，逐字段对照音乐数据；原 schema v10 保持不变。没有操作用户真实库。

## 修复与测试诊断记录

- 修复用户暂停后迟到媒体错误可能重启播放的问题，增加明确播放意图与请求版本保护。
- 修复旧切歌请求迟到可能暂停新音频的竞争；不对旧 Promise 完成执行全局 pause。
- 单曲/单项循环复用仍有效地址，避免每次结束都重复请求。
- 退还保活音频时清除已删除歌曲的系统媒体信息；恢复旧保活偏好而不修改用户设置。
- 初次浏览器运行缺少 Chromium：13 个服务端用例通过，11 个 UI 用例未启动，退出 1；随后安装项目指定浏览器并真实执行。
- 夹具初期错误地把“全部歌曲”的 ID 排序当成歌单源顺序，已改为选中实际歌单后验证第 51 首，未修改排序断言预期。
- ZIP 初期比较 JSON 属性顺序，改为完整对象深度相等，未删除字段检查。
- 手工真实验收脚本最初以异步 waitForFunction 谓词误将 Promise 当成已就绪；改为同步状态判据后实际等到音频推进。
- Vite 热更新把 UI 导入变成 `player.ts?t=...`，测试直接导入原路径产生两实例。记录实际模块 URL 后冻结源码重启 Vite；全部相关测试以相同严格状态断言通过。早期失败和退出 130 的中断不计入通过数。
- 性能夹具最初在输入框尚未可编辑时打字，发生在音乐未开始之前；按真实可编辑前置条件后，对比相同输入动作并检查完整输入值。

## 修改范围

- 新增：`api/music.js`、`server/netease.mjs`、`src/music/{types,client,storage,importer,player}.ts`、`src/music/MusicApp.tsx`、`src/music/music.css`。
- 必要集成：`src/main.tsx` 原音乐占位分支改为 lazy 应用；`src/store.ts` 仅增加可选音乐记录类型；`src/AudioKeepAliveSettings.tsx` 共享全局媒体元素；`vite.config.ts` 本地复用相同 API handler。
- 测试：`tests/netease-api.spec.ts`、`tests/netease-music.spec.ts`、`tests/netease-chat-performance.spec.ts`。
- 没有改动聊天生成、人设、世界书、记忆、QQ/微信、API 配置、备份恢复核心或数据库版本。

## 仍需验收

- 真正 iPhone Safari / standalone PWA 的音频授权、触控、锁屏与系统媒体控制，系统音量行为、切后台及长时间播放。
- 一个真实有效的网易云短链接（模拟逐跳与 SSRF 已测试）。遇到平台 JS 跳转或新的官方分享域名会明确失败；没有抓取任意网页脚本或放开代理。
- 官方接口非契约化，随地区、版权、账号和平台策略可能改变。失效错误需用户重试；不提供匿名权限以外的资源。
- PWA 被系统完全终止后不会继续生成前端音频，不承诺 iOS 永久后台执行。
- 远程 Preview 所在区域到网易云的实际网络可用性必须与本地分开验证。

## 最终测试结果

共 355 个不同用例：**336 通过、19 失败、0 跳过**。失败 19 项均在未修改 main 上实际复现；没有把失败写成通过，未修改这些断言。

| 组 | 通过 | 失败 | 跳过 | 退出码 |
|---|---:|---:|---:|---:|
| 音乐 API + 浏览器专项 | 38 | 0 | 0 | 0 |
| 原有聊天扩展回归（含世界书与 ZIP） | 285 | 19 | 0 | 1 |
| 完整历史 + 音乐长聊天性能 | 13 | 0 | 0 | 0 |
| main 上对应 19 项失败对照 | 0 | 19 | 0 | 1 |
| TypeScript / Production build | 通过 | — | — | 均 0 |

38 项新专项、13 项串行组与 304 项扩展组无重叠；较早重复运行不累加。38 项包含 API 15 项、浏览器 23 项；串行组包含原历史 12 项和新增音乐性能 1 项。ZIP 既有测试 10 项全部通过，新音乐隔离库恢复也通过。`npm ci` 退出 0。

连续 80 次拖动的写库从实测 **82 次降至 2 次**，最终位置都是精确 7.9 秒。暂停在加载中也可取消；迟到地址不能开播。

### main 基线逐项对照

两版使用相同 Node/npm、同一 package-lock 及依赖、相同测试代码和夹具、相同 Chromium iPhone 13 配置。main 为 git archive 的原始源文件，单独目录及独立 Vite 依赖缓存；串行切换服务，未复用功能分支页面。main 对照只运行对应失败项，不重复计入总用例。

1. `chat-context-regression.spec.ts` — 最终请求：人物卡完整、当前行动在末尾、Daily/World/角色/记忆作用域隔离 openai-compatible：功能分支 `failed` / main `failed`。错误首行一致：True。
2. `chat-context-regression.spec.ts` — 最终请求：人物卡完整、当前行动在末尾、Daily/World/角色/记忆作用域隔离 gemini：功能分支 `failed` / main `failed`。错误首行一致：True。
3. `daily-reply-integrity.spec.ts` — Daily 恢复原有回复长度请求：无新增简洁指导，人设与用户长内容要求完整保留：功能分支 `failed` / main `failed`。错误首行一致：True。
4. `generation-tasks.spec.ts` — 保存事务交出的路径身份稳定；后台超时保留用户消息且不重试、不伪报完成：功能分支 `timedOut` / main `timedOut`。错误首行一致：True。
5. `lore-atomic-injection.spec.ts` — 日常全局世界书超预算时不中断聊天：功能分支 `failed` / main `failed`。错误首行一致：True。
6. `lore-atomic-injection.spec.ts` — 常驻世界书优先保留完整规则片段，超预算不中断：功能分支 `failed` / main `failed`。错误首行一致：True。
7. `lore-atomic-injection.spec.ts` — 世界书优先级与完整性：高优先级先占预算，部分注入可诊断：功能分支 `failed` / main `failed`。错误首行一致：True。
8. `lore-atomic-injection.spec.ts` — 世界书限制条件不能脱离主规则单独注入：功能分支 `failed` / main `failed`。错误首行一致：True。
9. `lore-atomic-injection.spec.ts` — 独立段落的禁止规则不被错误合并到上一段：功能分支 `failed` / main `failed`。错误首行一致：True。
10. `lore-atomic-injection.spec.ts` — 预算容得下完整段落时不拆散隐含的性格限制：功能分支 `failed` / main `failed`。错误首行一致：True。
11. `lore-editor.spec.ts` — iPhone 点击明确导入按钮触发文件选择器并预览确认：功能分支 `timedOut` / main `timedOut`。错误首行一致：True。
12. `lore-editor.spec.ts` — 完整编辑器保存、折叠摘要、复制、非法正则提示和普通 v4 默认值：功能分支 `timedOut` / main `timedOut`。错误首行一致：True。
13. `lore-editor.spec.ts` — 纯函数激活、稳定排序、概率边界、正则安全、位置与扫描深度独立：功能分支 `timedOut` / main `timedOut`。错误首行一致：True。
14. `lore-editor.spec.ts` — 最终 API 请求保留 Role，Gemini 安全降级并保留位置内容：功能分支 `timedOut` / main `timedOut`。错误首行一致：True。
15. `lore-editor.spec.ts` — 明确角色不支持时安全降级一次，异常正则不会冻结聊天：功能分支 `timedOut` / main `timedOut`。错误首行一致：True。
16. `lore-fold.spec.ts` — 默认折叠、开关独立、展开状态不因持久化丢失，刷新仍保留启停：功能分支 `timedOut` / main `timedOut`。错误首行一致：True。
17. `lore-fold.spec.ts` — 搜索筛选、分页、书复制与二次确认删除，筛选不清除展开状态：功能分支 `timedOut` / main `timedOut`。错误首行一致：True。
18. `lore-fold.spec.ts` — 导入后仍折叠，禁用后 Prompt 立即不注入且绑定和条目不变：功能分支 `timedOut` / main `timedOut`。错误首行一致：True。
19. `request-diagnostics.spec.ts` — 世界书触发、重复内容、插入角色/位置、跳过原因及预算可追踪，不自动去重或改写：功能分支 `failed` / main `failed`。错误首行一致：True。

错误断言摘要保存在 `results.json` 的 comparison。世界书旧裁剪/预算、旧桌面入口及既有聊天请求契约不属于音乐范围，没有恢复废弃规则或改动世界书/生成机制。后台超时用例在 main 同样 60 秒后找不到失败详情入口；本轮保留证据，没有猜测已修复。

### 可复现命令

```sh
npm ci
npm run typecheck
npm run build
npx playwright test tests/netease-api.spec.ts tests/netease-music.spec.ts --workers=2
npm run test:chat-regression -- tests/lore-fold.spec.ts tests/lore-editor.spec.ts tests/lore-atomic-injection.spec.ts tests/backup-zip.spec.ts --grep-invert 'chat-history-window' --workers=4
npx playwright test tests/chat-history-window.spec.ts tests/netease-chat-performance.spec.ts --workers=1
```

本地真实接口测试通过复用同一个 `api/music.js` handler 的 Vite 服务执行。开发机 Node 默认不走已配置出站代理会 ECONNREFUSED，设置开发进程 `NODE_USE_ENV_PROXY=1` 后官方 API HTTP 200；没有把该变量写入生产配置。真实媒体浏览器通过开发机代理运行；真实 iPhone 网络/TLS 仍待验收。

### 截图与残余风险

![真实网易云歌曲播放后恢复的移动视口](live-playback.jpg)

390/430 px 合成数据管理截图保留在本地 artifacts。截图和 Chromium 测试不能代替物理 iPhone。

尚未测试有真实 QQ/微信绑定时的后台负载；既有 QQ 全库存储变更监听可能被音乐检查点唤醒。本轮没有改动 QQ/微信逻辑，未调用其真实接口或用户 API Key。

音乐功能可进入 Preview 人工验收；由于既有 19 项测试仍失败，以及真实短链、iPhone/PWA 与平台授权边界未验收，不建议直接合并或发布正式版。保持 Draft。
