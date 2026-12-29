# Skydive Flow

在 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）里用**语音或文字**实时操控 Windows 桌面的实验性插件：原生置顶浮窗 sidecar + DSH Host 实时编排引擎 + DSH 界面胶囊。

> 灵感来自 OpenAI 的 Skydive（ChatGPT 桌面端的语音/视觉电脑操作界面），**完全独立实现，与 OpenAI 无关联、未使用其任何代码或模型**。当前处于开发中的原型阶段（2026-12-28 快照），按正版公开功能对照自评约四成，详见 [docs/PROGRESS.md](docs/PROGRESS.md)。

**下载试用（给朋友）**：打开 [Releases](https://github.com/steven-jzt/skydive-flow/releases) 下载最新的 `SkydiveFlow-<版本>.zip` → 完整解压 → 双击 `install.cmd` → 按脚本提示在 DSH 里添加插件。详细步骤、安全与隐私、FAQ 见 [docs/INSTALL.md](docs/INSTALL.md)。

> v0.2.0 新增：**屏幕指导标注**（`point/circle/arrow/label/clear`，全屏置顶、鼠标穿透、不进截图）与**声学 barge-in**（播报时直接说话即可打断并继续聆听）。v0.2.1 增加可选**唤醒词**（`wakeWord`，防会议/视频人声被当指令）、`skydive_flow_overlay` 工具与正版调研笔记（[docs/research/skydive-genuine-notes.md](docs/research/skydive-genuine-notes.md)）。v0.2.2 借鉴 DSH 内置 CUA 的“按应用授权”思路，加入**受保护应用拦截**（`protectedApps`）与调研笔记 [docs/research/dsh-cua-notes.md](docs/research/dsh-cua-notes.md)。v0.2.3 修正“最小化桌面”只收当前最上层窗口，新增**恢复刚刚最小化的窗口**（`window restore_last`）与“只说不做却声称完成”的自动校验。v0.2.4 修复**左上角/右上角同时出现两个输入窗口**：同一时间只显示一个输入入口。v0.2.5 增加 `floatingBar` 开关：**左上角黑色悬浮条可以彻底关掉/隐藏**（热键、语音、TTS 与 DSH 胶囊照常）。

## 它能做什么

- 在 DSH 里点右上角 Skydive Flow 胶囊的「开始聆听」，或按 `Ctrl+Alt+F9`/`Fn+F9` 开始**持续聆听**；在其他应用里也可以单击左上角黑色浮窗（或同样按热键）：说话 → 边说边转写 → 模型流式输出动作 → 桌面立即执行 → TTS 播报回复；再点/再按一次停止。
- **单一输入入口（v0.2.4）**：DSH 在前台时只显示右上角的 Skydive Flow 胶囊（文字指令/设置/开始聆听），左上角黑色全局悬浮条自动隐藏；切到其他应用（或最小化 DSH）时才显示左上角悬浮条。这样不会同时出现两个“输入窗口”；全局热键 F9/F10 始终有效。
- **关闭/最小化黑色悬浮条（v0.2.5，`floatingBar`）**：在 DSH 右上角胶囊 → 设置里取消勾选「显示左上角黑色悬浮条（切到其他应用时）」，或调用 `skydive_flow_settings({"set":{"floatingBar":false}})`。关掉后左上角黑色悬浮条在**任何应用上都不显示**（相当于最小化到后台），但 sidecar、F9/F10 热键、语音、TTS 和 DSH 胶囊全部照常；想恢复时重新勾选即可。
- **边说边做**：语音稳定到一定长度且含动作词时提前执行；执行期间可继续补充/改口（转向时保留已完成步骤）。
- **多步任务**：模型输出 `look` 后自动重新抓取截图、携带“已执行动作 + 上一轮备注”继续决策（默认最多 4 轮，可在设置里调 1–8）。
- **随时打断**：F10 / 胶囊「急停」/ 语音“停止、取消、停、急停”；TTS 播报中单击浮窗或按 F9 会打断播报并保持/开启聆听。
- **本地即时指令（不调模型、不抓图）**：把当前窗口最小化/最大化/还原、恢复刚刚最小化的窗口、显示桌面、鼠标移到屏幕中央/四角、“打开记事本/微信/浏览器/QQ…”（本地开始菜单/桌面快捷方式索引，叫不准自动交回模型）、“你好/谢谢”等简单寒暄。实测首 token 0ms、首动作 4–82ms、完成 0.1–0.3 秒；必须问模型的任务首 token 约 1.3–1.4 秒（模型自身耗时，见 [docs/SPEED.md](docs/SPEED.md)）。
- **时延观测**：`skydive_flow_status` 显示最近一次“触发 → 首 token（instant/model）→ 首动作 → 完成”；事件流有 `metric` 事件（prepare / ttft / instant / act）。
- **停止口令更可靠**：说“停止，停。”“停一下”“停下来吧”“算了”“别动了”都会直接停止，**停止的同时关闭聆听**回到待命（下次点黑窗/F9 是重新开始聆听，不会再出现“点了反而关掉”的错位）；partial 阶段已处理的停止/允许/拒绝/继续不会被 final 重复提交给模型；整句识别为空时重试一次并用同句 partial 兜底；`skydive_flow_diag` 显示 DSH 当前语音转写 provider。
- **屏幕指导 / 标注**：`point x y [说明]`、`circle x y [说明]` / `circle x1 y1 x2 y2`、`arrow x1 y1 x2 y2`、`label x y 文本`、`clear`。标注画在全屏置顶、**鼠标穿透、不抢焦点**的透明叠加层上（红圈+白描边、深色文字气泡），只显示、不注入键鼠；“教我/在哪里/指给我看”这类请求会用标注指位置 + 一句说明，不替你点。真正执行点击/输入/按键/滚动/窗口/启动时自动清除标注，`clear`、F10、语音“停止”、急停也会清。
- 也可以直接调用工具 **`skydive_flow_overlay`**（op=point|circle|arrow|label|clear）画/清除同样的标注；不移动鼠标、不点击。
- **可选唤醒词（`wakeWord`）**：在设置里设一个唤醒词（如 `小天`）后，连续聆听中**只有以它开头的新语音指令才会执行**，会议/视频/旁人说话会被忽略（`wake_ignored` 事件）；“停止、允许、拒绝、继续”等控制口令仍无需唤醒词。留空=关闭（默认）。标注层通过 `WDA_EXCLUDEFROMCAPTURE` **不进截图/录屏**，模型的下一张截图不会拍到自己的标注。
- **受保护应用（`protectedApps`，v0.2.2，借鉴 DSH CUA）**：对密码管理器（KeePass/1Password/Bitwarden/LastPass/Dashlane/Keeper/EnPass/RoboForm）和 Windows 登录/授权界面（LogonUI/consent/CredentialUIBroker/LockApp）的窗口**直接拒绝注入键鼠**；可在设置里追加自己的进程名（逗号分隔）。`type/key` 看前台窗口、`click` 看点击点命中的窗口、`scroll` 看光标下窗口。局限：浏览器里的网页版密码管理器进程是浏览器本身，无法按进程区分。
- **“最小化桌面/最上层窗口”只最小化当前前台窗口（v0.2.3）**：`最小化桌面`、`把桌面最小化`、`把最上面的窗口最小化`、`最小化最上层窗口` 等本地即时执行 `window minimize`（只收当前前台那一个）。`显示桌面`、`最小化所有窗口`、`收起全部窗口` 才是 Win+D（收起全部）。提示词也写清了区别，避免模型按“显示桌面”理解而把全部窗口都收掉，或误用 `win+shift+m`（那是恢复已最小化窗口）。
- **恢复刚刚最小化的窗口（v0.2.3）**：`把刚刚最小化的界面打开`、`打开刚才最小化的窗口`、`把刚才的窗口恢复`、`把刚刚最小化的那个窗口重新打开` 等本地即时执行 `window restore_last`。sidecar 用 `WinEventHook` 跟踪最近被最小化的窗口句柄，精确恢复那一个并激活到前台（实测：“最小化当前窗口” → `window restore_last -> hwnd 265194 fg=265194`）；ASR 把“窗口”识别成“窗/创”的残句（如“最小化的创。”）也按“恢复上一个最小化窗口”处理。明确要求“恢复所有最小化窗口/把所有最小化的窗口都打开”才用 `key win+shift+m`。
- **禁止“只说不做却声称完成”（v0.2.3）**：明确的动作请求若这一轮**没有执行任何实际桌面动作**（只有 say/overlay 不算），而回复声称“已最小化/已打开/已完成…”，会先自动纠正并重试一次（提示模型直接执行）；重试后仍只说不做，就把回复改成实话（“我没有实际执行任何桌面操作…”）并覆盖错误播报，事件里记 `claim_blocked` / `claim_retry` / `claim_corrected`。
- **声学 barge-in（播报时直接说话打断）**：TTS 播报期间用更高门槛（RMS 0.055，本机实测回声峰值约 0.027）检测“抢话”，持续约 0.2 秒即停播并恢复/保持聆听，不用点黑窗或按 F9。检测期间的音频丢弃、不送识别（所以不会把自己的播报当指令执行）。可在设置里关闭（`bargeIn`，默认开；回声大的设备关掉即可）。
- **用户接管**：操作期间移动鼠标（>18px）或按键/点击 → 自动暂停并交还控制；说“继续/恢复/继续任务/接着做”或调用 `skydive_flow_resume` 恢复。
- **确认流**：模型可用 `confirm` 停下等确认；确认按钮（浮窗/胶囊）或语音“允许/确认/确认授权、拒绝/取消”均可答复。
- **本地安全门禁**：`type/key` 前用 UIA 检查密码框焦点并拒绝；点击/回车前探测目标名称，命中高危词（删除、支付、发送…）强制走确认；刚 `type` 过文字再按回车也强制确认（覆盖 Chromium/Electron 网页内容探测不到按钮名的情况）。可在设置里关闭。
- **设置面板**（DSH 右上角胶囊 → 设置）：语音播报、流式识别、高危操作需确认、完成后自审 4 个开关；视觉轮数上限（1–8）、提前执行最少字数（4–30）两个步进器；改动立即生效并存盘。
- 其他：可选完成自审（默认关，4 秒超时）、坐标越界（0..1000）拒绝、`click x=.. y=.. button=.. count=..` 写法容忍。

## 目录结构

```
plugin/                         DSH 插件包 @local/dsh-skydive-flow（v0.2.5）
  index.js                      Host：工具注册、decide/reflect 模型调用、语音转写桥、安全门禁、RPC、设置
  engine.js                     与宿主无关的流式编排引擎（纯 ESM）+ 风险词评估
  client.js                     Web Client：shell.overlay 胶囊、确认/急停/输入/设置面板
  sidecar.js                    sidecar 子进程桥
  cordis.patch.yml              插件声明
  package.json / locale / icon
  native/SkydiveOverlay.cs      原生 WinForms sidecar 源码：浮窗、热键、麦克风 VAD、TTS、键鼠注入、UIA 门禁、UIA 探测
  native/SkydiveOverlay.exe     已构建的 sidecar（Windows x64，随仓库提供）
  test/engine.test.mjs          引擎单测（33 项）
  test/client.test.mjs          Client 渲染冒烟测试（5 项，不启动浏览器）
  README.md                     详细开发日志、实测记录与已知限制
docs/
  ARCHITECTURE.md               架构、协议与演进记录
  PROGRESS.md                   2026-12-28 进度快照与“对照正版 Skydive 的差距”评估
  INSTALL.md                    给试用者的安装/安全/反馈说明
  SPEED.md                      2026-12-29 速度优化笔记：公开插件调研、耗时拆解、实测与下一步
  research/skydive-genuine-notes.md  正版 OpenAI Skydive 调研（官方/第三方来源 + 8 条可落地建议）
  research/dsh-cua-notes.md      DSH 内置自动电脑操作（CUA）调研：设计亮点、对比、可借鉴项
tools/
  build-native.ps1              重新编译 sidecar 并部署到 ~/.dsh-skydive-flow/bin
  package-release.ps1           生成分享包 dist\SkydiveFlow-<version>.zip
  smoke-sidecar.mjs 等           手动冒烟/测试脚本
install.cmd / install.ps1       分享包安装脚本（复制插件 + 检查 DSH + 打开目录/指引）
uninstall.cmd / uninstall.ps1   分享包卸载脚本
```

## 安装与运行（Windows）

前提：Windows 10/11 x64、DSH Desktop（在 0.4.0-rc.1 上开发/测试，`plugin/package.json` 声明 `engines.dsh: ^0.4.0-rc.1`）。要让它在屏幕上“看”并操作，DSH 的默认模型需支持图片输入；语音还需要 DSH 的语音输入/转写服务可用（纯文字输入不依赖语音服务）。

**分享给朋友试用（推荐）**：用 `tools\package-release.ps1` 生成 `dist\SkydiveFlow-<version>.zip`（含插件、预编译 sidecar、`install.cmd` / `uninstall.cmd` 和 [docs/INSTALL.md](docs/INSTALL.md)）。对方完整解压后双击 `install.cmd`，脚本把插件复制到 `%LOCALAPPDATA%\SkydiveFlow\plugin` 并打开该目录；最后在 DSH 里用「插件 → 添加插件 → 本地目录」选它（或让 DSH 助手用 `plugin_manager` 安装该目录）并启用即可。安装脚本不改 DSH profile。

**从源码安装**：在 DSH 的插件管理里把本地目录 `plugin/` 作为插件安装并启用（本机是 link 方式挂载到 desktop profile，包名 `@local/dsh-skydive-flow`）。无需另行构建 sidecar：仓库自带 `plugin/native/SkydiveOverlay.exe`，插件加载时会把它复制到 `%USERPROFILE%\.dsh-skydive-flow\bin` 并启动。DSH 页面右上角出现 **Skydive Flow** 胶囊、屏幕左上角出现黑色浮窗即装好（看不到胶囊就刷新一下 DSH 页面）。

修改 C# 后重建（需要 .NET Framework 4.x 的 `csc.exe`；重建前先在插件管理里停用插件并结束 `SkydiveOverlay` 进程）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\build-native.ps1
```

## 使用

- **文字**：点 DSH 右上角 Skydive Flow 胶囊 → 输入指令 → 发送（或在任意 DSH 对话里调用 `skydive_flow_run`）。
- **语音**：单击左上角黑色浮窗，或按 `Ctrl+Alt+F9`（部分笔记本需 `Fn+F9`）。轻点 F9 切换持续聆听，按住 F9 ≥350ms 是按住说话、松开提交。`Ctrl+Alt+F10` 急停。
- **确认/拒绝**：点浮窗或胶囊上的按钮，或说“允许/确认/确认授权”“拒绝/取消”。
- **设置**：胶囊 → 展开卡片底部「设置」。
- **Agent 工具**：`skydive_flow_run`、`skydive_flow_status`、`skydive_flow_events`、`skydive_flow_stop`、`skydive_flow_confirm`、`skydive_flow_resume`、`skydive_flow_settings`、`skydive_flow_listen`、`skydive_flow_diag`、`skydive_flow_probe`、`skydive_flow_models`、`skydive_flow_voice`（WAV 回放测试）。

## 测试

```powershell
node --test plugin/test/engine.test.mjs plugin/test/client.test.mjs
```

当前 **39 项全部通过**（引擎 34 + Client 渲染 5）。JS 语法自检：`node --check plugin/index.js` 等。C# sidecar 没有自动化测试，靠编译 + 手动冒烟脚本 + `--overlay-selftest` 离屏渲染 + 真实“最小化→恢复”回归；barge 检测器与受保护应用匹配有反射单测。

## 已知限制（务必先读）

- **真机验收不完整**：多步 `look`、接管暂停/恢复、高危词门禁、密码框拦截、设置面板主要靠单测/编译验证；真实桌面上的点击准确率、延迟、误触发尚未系统评测。
- **感知**：每次决策只拿一张静态截图；决策/执行期间的 1fps 帧流只做缓存，靠模型主动 `look` 再看（默认最多 4 轮）；没有正版那样的实时视频流。
- **语音**：ASR 转文字再进模型（不是音频 token 直喂）；TTS 播报期间连续聆听静音，没有无热键的声学打断；TTS 无队列。
- **操控**：坐标由视觉模型目测 0..1000 归一化，小按钮易偏；只有 click / move / type / key / scroll / wait，**没有拖拽、长按、悬停、元素级定位**。
- **门禁**：Chromium/Electron 网页内容里 UIA 只能读到文档级节点，点击类风险目标主要靠“输入后回车”兜底和模型主动 `confirm`。
- **平台**：仅 Windows + DSH Desktop；有分享包与 `install.cmd` 安装脚本（复制插件、检查环境；最后一步需在 DSH 里点一次「添加插件」，脚本不自动改 profile）；无自动注册/自动更新/代码签名/首次引导；私有原型，未声明开源许可证。

完整开发日志与实测记录见 [plugin/README.md](plugin/README.md)，架构见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)，对照正版的功能差距与优先级见 [docs/PROGRESS.md](docs/PROGRESS.md)。

## 与正版 Skydive 的关系

本项目的目标参考是 OpenAI 在 ChatGPT 桌面端推出的 Skydive（语音/文字 + 实时屏幕感知的电脑操作界面）：

- [Meet Skydive（OpenAI，2026-12-14）](https://openai.com/zh-Hans-CN/index/meet-skydive/)
- [Using Skydive on Mac and Windows（OpenAI Help Center）](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)

Skydive Flow 是独立实现，不包含 OpenAI 的代码、模型或服务；相关名称仅用于说明灵感来源与对照目标。
