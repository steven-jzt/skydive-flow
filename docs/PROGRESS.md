# 进度快照（2026-12-28）

本文件记录项目当前完成度、验证状态，以及对照正版 OpenAI Skydive 的差距评估。后续进展请更新本文件或 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 1. 当前状态

- 形态：DSH Desktop 插件 `@local/dsh-skydive-flow` v0.2.5 + 原生 Windows sidecar（WinForms 浮窗）+ DSH Web Client 胶囊。仅 Windows。
- 插件已安装到本机 DSH desktop profile（link 方式）并启用；sidecar 运行中。
- 代码规模：Host ~970 行、引擎 ~742 行、Client ~211 行、C# sidecar ~1451 行。
- 自动化测试：**39 项通过**（`node --test plugin/test/engine.test.mjs plugin/test/client.test.mjs`）：引擎 34 项 + Client 渲染 5 项。
- 分享试用包：`tools\package-release.ps1` 生成 `dist\SkydiveFlow-<版本>.zip`（插件 + 预编译 sidecar + `install.cmd`/`uninstall.cmd` + [INSTALL.md](INSTALL.md)）。安装脚本会复制插件到 `%LOCALAPPDATA%\SkydiveFlow\plugin`、检查 DSH 环境并打开该目录；**最后一步“在 DSH 里添加插件/启用”仍需在 DSH 内完成**（脚本不改 profile）。
- 速度优化（2026-12-29）：本地即时指令（窗口最小化/最大化/还原、显示桌面、鼠标锚点、应用启动、寒暄）、后台应用索引、即时指令跳过抓屏、更早的 partial/静音判定、模型信息缓存、时延指标。详见 [SPEED.md](SPEED.md)。
- 确认态修复（2026-12-29 凌晨，v0.1.2）：确认状态下的“新指令/更正”不再被忽略（停止旧待确认任务并以新文本重跑）；任何渠道回答确认后立刻停 TTS；确认提示朗读截断；final 转写优先（abort 过期 partial）；新增 `audio` / `confirm_answer` / `confirm_superseded` 事件与 ASR `tookMs` 计时。
- 停止与识别兜底（2026-12-29 凌晨，v0.1.3）：`isStopCommand` 容忍“停止，停。/停一下/停下来”等；**控制语音（停止/允许/拒绝/继续）被 partial 处理后，同一句 final 不再送模型**；语音停止同时关闭聆听（避免点黑窗被反向切掉的错位）；VAD 静音判定回到 600ms、最短语音 250ms（减少半句/空识别）；final 为空重试一次 + 同句 partial 兜底；可选 `asrProvider` / `language` 设置（默认跟随 DSH；本机云端 deepseek-asr 约 0.65s、本地 sensevoice-local 约 3s，默认不改）；diag 显示 STT provider。
- 夜间推进（2026-12-29 凌晨，v0.2.0）：**屏幕叠加指导层**（`point/circle/arrow/label/clear`；全屏置顶、鼠标穿透、不抢焦点；红圈白描边 + 深色文字气泡；离屏 `--overlay-selftest` 渲染 PNG + 实屏模型标注截图验证；状态类动作/clear/F10/停止自动清除）；**声学 barge-in**（播报期间高门槛 RMS 0.055、约 200ms 抢话检测 → 停播并恢复聆听；检测期音频丢弃防自触发；`bargeIn` 设置默认开，侧栏/设置面板可关；BargeDetector 经反射单测：回声 0.027×50 帧不触发、0.10×2 帧触发、单帧尖峰/交替噪声不触发）。详见 [SPEED.md](SPEED.md) 与 ARCHITECTURE §24。
- 夜间推进续（v0.2.1）：`skydive_flow_overlay` 工具（直接画/清标注）；**标注不进截图**（`WDA_EXCLUDEFROMCAPTURE`，CopyFromScreen 实测截图中看不到标注）；可选**唤醒词门控**（`wakeWord`：只有以它开头的新指令才执行，停止/允许/拒绝/继续不受限；实测无唤醒词的“打开记事本”被 `wake_ignored`、带“小天”的指令被去掉前缀后执行）；正版调研笔记 [research/skydive-genuine-notes.md](research/skydive-genuine-notes.md)。
- 借鉴 DSH CUA（v0.2.2）：新增 `protectedApps` 应用级拦截（默认 KeePass/1Password/Bitwarden/LastPass/Dashlane/Keeper/EnPass/RoboForm + LogonUI/consent/CredentialUIBroker/LockApp；type/key 看前台、click 看 WindowFromPoint、scroll 看光标窗口；可追加进程名；反射测试通过）；调研笔记 [research/dsh-cua-notes.md](research/dsh-cua-notes.md)（CUA 的按应用授权、窗口级无障碍树+元素 ref、窗口截图、后台消息优先 vs 系统输入、输入安静间隔、窗口 watch 提醒等）。
- 用户反馈“最小化桌面把全部窗口都最小化了 / 它不听指令而且在骗我”（v0.2.3）：根因是“最小化桌面”未走本地即时指令 → 模型按“显示桌面”执行了 Win+D；“已最小化”那句回复没有执行任何动作。修复：`最小化桌面/把桌面最小化/把最上面的窗口最小化/最小化最上层窗口` → 本地即时 `window minimize`（仅当前前台窗口）；`显示桌面/最小化所有窗口/收起全部窗口` 才用 `key win+d`；提示词新增规则 13–16（禁止谎报完成、直接命令要执行不要只讲解、window minimize 与 win+d 的区别、win+shift+m 是恢复而非最小化、恢复上次最小化用 `window restore_last`）；Host 增加“只说不做却声称完成”校验：明确动作请求且零实际动作（say/overlay 不算）却声称完成 → 自动纠偏重试一次，仍失败则改回复为实话并覆盖播报（`claim_blocked`/`claim_retry`/`claim_corrected` 事件）。
- 用户反馈“最小化当前界面后，把刚刚最小化的界面打开做不到第二步”（v0.2.3）：新增本地即时恢复：`把刚刚最小化的界面打开 / 打开刚才最小化的窗口 / 把刚才的窗口恢复 / 把刚刚最小化的那个窗口重新打开` 以及省略动词的 `把刚刚最小化的窗口 / 最小化的窗/创` → `window restore_last`（`恢复所有最小化窗口 / 把所有最小化的窗口都打开` 才 `key win+shift+m`）。sidecar 用 `WinEventHook(EVENT_SYSTEM_MINIMIZESTART)` 跟踪最近被最小化的窗口句柄，`window minimize`/`key win+d` 也显式记录；`window restore_last` 恢复最近那个窗口并在 UI 线程用 `AttachThreadInput` + `SetForegroundWindow`/`SetFocus` 激活（`SwitchToThisWindow` 兜底）。实测 10:05：`最小化当前窗口` → `window minimize -> hwnd 265194`；`把刚刚最小化的界面打开` → `window restore_last -> hwnd 265194 fg=265194`；另用临时测试窗口验证 hook 跟踪手动最小化并恢复到前台（`restore_last -> hwnd 2431748 fg=2431748`）。单测 39 项。
- 用户反馈“左上角、右上角各有一个输入窗口”（v0.2.4）：排查确认不是重复进程/重复实例，而是两套 UI 同时存在——左上角是 sidecar 的原生黑色全局悬浮条（语音/全局状态），右上角是 DSH 里的 Skydive Flow 胶囊展开面板（文字输入/设置）。修复为**同一时间只显示一个输入入口**：sidecar 每 400ms 检查前台窗口，若为 DeepSeek Harness（桌面端或浏览器里的 DSH 页面标题含 “DeepSeek Harness”）就隐藏左上角悬浮条，只保留 DSH 右上角胶囊；切到其他应用/最小化 DSH 时再显示悬浮条。F9/F10 全局热键、语音、TTS、确认/拒绝、文字输入、设置都不受影响。反射验证 `IsDshWindow(DSH hwnd)=True`、`IsDshWindow(Edge hwnd)=False`；重载后热键注册正常；实际隐藏待用户切回 DSH 确认（前台切焦点测试会打扰用户，未强行切换）。
- 用户反馈“黑色悬浮条可否关掉或最小化”（v0.2.5）：新增设置 `floatingBar`（默认开）；关掉后左上角黑色悬浮条在任何应用上都不显示（相当于最小化到后台），sidecar 进程、F9/F10 热键、语音、TTS 与 DSH 胶囊照常。DSH 胶囊设置面板新增复选框「显示左上角黑色悬浮条（切到其他应用时）」；Host 在 hello 与设置变更时发 `{cmd:'floating_bar', on}`；sidecar `OverlayForm.SetFloatingBar` 与 `SyncOverlayVisibility` 按 `floatingBarEnabled && !dshForeground` 决定显示。验证：front=Edge 时 `floatingBar=true` → overlay visible=True；设 false → visible=False；再设 true → visible=True；最后为用户设为 false（当前隐藏）。单测仍 39 项（Client 设置复选框 5→6，新增 floatingBar RPC 断言）。
- 真机已验证（历史实测）：真实麦克风持续聆听与识别、流式 partial、TTS 播报与点击/热键打断、语音确认/拒绝/停止口令、`move`/`click`/`type` 执行、点击浮窗开始聆听、用户接管暂停的手动路径、`window minimize` 只收当前前台窗口、`window restore_last` 恢复刚刚最小化的窗口并回到前台。
- 仅单测/编译验证（未系统真机验证）：多步 `look` 循环、用户接管后自动暂停与恢复、高危词确认门禁、密码框拦截、设置面板、声学打断相关逻辑。

## 2. 已完成能力

| 能力 | 说明 |
|---|---|
| 语音链路 | winmm 16k 单声道 PCM16 采集；能量 VAD；约 600ms partial；`StopContinuous` 先提交进行中的句子；`feed_wav` 回放测试 |
| 热键/浮窗 | `Ctrl+Alt+F9` 轻点=持续聆听切换、按住 ≥350ms=按住说话；`Ctrl+Alt+F10` 急停；单击/拖动黑框；部分笔记本需 `Fn+F9` |
| 流式 DSL | `click [right\|double] x y`、`move x y`、`type 文本`、`key ctrl+c`、`scroll dx dy`、`wait ms`、`say 文本`、`confirm 文本`、`done [文本]`、`look [备注]`（`see`/`again` 别名）；坐标 0..1000 |
| 引擎 | 逐行流式执行、steer 转向、急停、confirm 门禁（120s 超时）、partial 提前执行（≥12 字 + 动作词，间隔 900ms）、多步 `look`（默认 4 轮）、可选完成自审（默认关，4s 超时）、`pause/resume`、越界坐标拒绝、click 的 key=value 容忍 |
| 语音控制层 | 停止词、确认/拒绝词在 partial 阶段即生效；唤醒后说“停止/取消/停/急停/stop”急停 |
| TTS | System.Speech（默认中文 Huihui），播报时抑制连续聆听 VAD；F9/单击可打断并保持聆听；无队列 |
| 本地安全 | 密码框焦点 UIA `IsPassword` 拦截 `type/key`；高危词门禁（click 目标 UIA 探测 / enter·space 焦点探测 / `type` 后回车兜底）；可关闭（`safetyGate`） |
| 设置 | DSH 胶囊内「设置」面板：tts、partialAsr、safetyGate、reflect 开关；maxVisualSteps 1–8、earlyMinChars 4–30；落盘 `~/.dsh-skydive-flow/config.json`；工具 `skydive_flow_settings` |
| 诊断 | `skydive_flow_events/diag/probe/listen/status/models`、`skydive_flow_settings`；sidecar `diag` 命令 |
| Agent 工具 | `skydive_flow_run/stop/status/events/confirm/resume/settings/listen/diag/probe/voice/models` |
| 本地即时指令（2026-12-29） | 窗口最小化/最大化/还原（Win32）、显示桌面、鼠标移动到屏幕中央/四角、打开本地有快捷方式的应用（开始菜单/桌面索引 + 内置系统工具）、简单寒暄；不调模型、不抓图；匹配不确定时交回模型；`window`/`launch` 动作与 `metric` 时延事件 |

## 3. 对照正版 Skydive 的完成度（自评）

依据 OpenAI 官方公开资料：[Meet Skydive（2026-12-14 发布，12-18 更新接入 Windows）](https://openai.com/zh-Hans-CN/index/meet-skydive/)、[Using Skydive on Mac and Windows](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)。**仅为功能对照，未上手实测正版。**

| 维度（权重） | 正版（公开资料） | 本项目现状 | 自评 |
|---|---|---|---|
| 输入与实时协作（15%） | 语音/文字同会话切换；未说完即开始做；随时补充/改口；音频 token 流直接进模型 | 黑框/F9 语音 + 胶囊文字；partial 稳定后提前执行；运行中可转向；ASR 转文字再进模型；声学 barge-in（播报时抢话停播）、可选唤醒词门控 | 60% |
| 看屏感知（15%） | 整个桌面的实时视频流，执行动作时持续观察 | 每轮决策 1 张截图；1fps 帧流仅缓存；靠 `look` 再看，默认最多 4 轮 | 35% |
| 操控能力与精度（20%） | 自有光标点击/输入/跨应用；官方称速度是旧电脑操作 10 倍以上 | click/move/type/key/scroll（SendInput）；纯视觉归一化坐标，小按钮易偏；无拖拽/长按/悬停/元素级定位 | 45% |
| 屏幕指导与叠加层（10%） | 指位置、圈点击点、画简单图示、批注、屏上文字回复、文字样式可调 | v0.2.0/0.2.1：`point/circle/arrow/label/clear` 全屏置顶、鼠标穿透、不进截图、深色气泡；可教/演示不点击，自动清除。尚未做自由手绘、单条删除、文字样式 | 45% |
| 用户控制与安全（15%） | 动鼠标/打字可暂停、停手可能自动继续；Stop 按钮/双击 Esc/启动快捷键停止；发送消息、永久删除前请用户检查并停几秒；实时安全拦截 | 移动或键鼠输入自动暂停、需说“继续”/调工具恢复；F10、胶囊/浮窗急停、语音停止；confirm + 本地高危门禁 + 密码框拦截 | 60% |
| 设置与体验（10%） | 自定义指令、动作/模型/鼠标速度档、快捷键可改、首次引导与权限向导、任务栏菜单 | 面板：TTS/流式识别/高危确认/自审/barge-in 5 开关 + 视觉轮数、提前字数；文件/Tool 另有 wakeWord、asrProvider、language、运行上限等；快捷键固定；无速度档/自定义指令/引导 | 40% |
| 隐私与信任（5%） | 官方称不存储、不保留画面/视频/麦克风音频 | 截图存入 DSH attachments、语音走 DSH 转写、记录留在 DSH 会话；无“不保留”承诺 | 30% |
| 平台与分发（10%） | Mac（macOS 26+）+ Windows，官方安装/更新 | 仅 Windows + DSH Desktop 插件；已有分享包 + install/uninstall 脚本（复制插件 + 指引，注册需在 DSH 里点一次）；无全自动安装/引导/自动更新 | 35% |

**加权合计约 46%**（v0.2.1 更新：叠加层 0%→45%、barge-in/设置加分后按上表权重重算）。只看核心“输入→看屏→操控→可接管”闭环约 48–52%。

> 说明：自己的路线图（引擎机制）完成度约 80%，与对照正版功能不是同一个口径——机制大多存在，但实时感知、叠加层指导、操控精度与产品化程度差距明显。

## 4. 差距的本质

1. **感知**：我们是“拍一张照片再想”，正版是“实时看着画面边看边做”。
2. **语音**：我们是 ASR→文字→模型，正版是音频 token 流直喂模型；TTS 期间无声学插话，打断要热键/点击。
3. **指导**：正版有一半是“教你做”（指、圈、画、标注、屏上文字），我们只做了“替你做”。
4. **操控粒度**：纯坐标目测 vs 更成熟的定位与速度；缺拖拽等基础动作。
5. **产品层**：设置、引导、速度档、隐私承诺、跨平台分发仍处原型阶段。

## 5. 我们相对正版的亮点

- 本地硬安全门禁（密码框拦截、高危词确认、“输入后回车”兜底）比依赖模型自觉更保守。
- 透明可调：事件流、诊断工具、可关自审、可调轮数；模型跟随 DSH 里选定的任意模型，不绑定 GPT‑6；代码在自己手里。

## 6. 后续优先级

| 优先级 | 事项 | 说明 |
|---|---|---|
| P0 | 真机验收与评测基线 | 多步 `look`、接管暂停/恢复、门禁、设置面板；记录点击命中率、完成率、端到端延迟（说完→首动作）、误操作率 |
| P0 | 屏幕叠加指导层 | **基础版已完成**（v0.2.0/v0.2.1：point/circle/arrow/label/clear、鼠标穿透、不进截图、自动清除、`skydive_flow_overlay` 工具）；剩余：自由手绘、单条删除、文字样式、定位准确度 |
| P1 | 自动重新看屏 | 动作后自动取最新帧、画面变化触发继续，不依赖模型主动 `look`，提高轮次上限 |
| P1 | 操控能力 | 先加 `drag`；再用 UIA/可访问性树做元素级定位，提高小目标命中率 |
| P1 | 语音实时性 | **基础版已完成**声学 barge-in（0.055 门槛/200ms，检测期音频丢弃防自触发）与更早 partial、ASR final 重试/partial 兜底；剩余：自适应回声参考/声纹、真实设备参数调优、本地 ASR 延迟（本机本地 SenseVoice 约 3s 暂不默认） |
| P2 | 失败恢复 | 点击落空/动作无效的自动识别、重试与回滚 |
| P2 | 体验与设置 | 速度档、自定义指令、可配置热键、首次引导、隐私说明 |
| P2 | 工程化与分发 | Host/C# 自动化测试、事件日志落盘、全自动注册安装器/自动更新/代码签名（当前分享包需在 DSH 里点一次“添加插件”）；`engines.dsh: ^0.4.0-rc.1` 已声明；Mac 支持为独立大项 |
