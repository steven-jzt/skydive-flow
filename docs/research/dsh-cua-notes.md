# DSH 内置「自动电脑操作」CUA 调研与借鉴（2026-12-29）

来源：
- DeepSeek 官方文档《自动电脑操作（Computer Use）》：https://api-docs.deepseek.com/zh-cn/guides/computer_use.md
- DSH 文档《自动电脑操作 MCP》：https://deepseek-harness.github.io/deepseek-harness/guide/computer-use-mcp.md
- 本机安装包 README：`resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-cua-windows/README.md`（Windows provider 的接口语义与交互规则；还有共享 `dsh-cua/README.md`）
- 本机 Host 服务目录（cordis_inspect）：`computerUse`（provider 注册：`register(name)`）、`cuaAccess`（系统权限/应用授权/鼠标键盘开关）、`cuaPrograms`（`cua_run_code` 环境）等。

## 1. 它是什么

- DSH **内置**的自动电脑操作（Computer Use / CUA），不是市场里的第三方插件。Windows 从 DSH 0.3.0-rc.3 起默认开启；macOS 14+ 与 Windows 11 x64，不支持 WSL。UI 路径：侧栏 **插件 → 内置插件配置 → 自动电脑操作**。
- 有 `cua_run_code` 工具（TypeScript 程序，同一连接保留变量/对象句柄），API 以 `cua` 对象组织：`cua.getCapabilities()`、`listApps/findApps/getApp` → `app.getWindows()` → `window.getAccessibilityTree()/getScreenshot()/click()/drag()/typeText()/pressKey()/scroll()/mouseMove()` 等；可把 CUA 作为 MCP 服务器（`dsh --profile cua-mcp`，工具 `cua_get_api_reference / cua_run_code / cua_reset`）给 Claude Code、Cursor、VS Code 等其他客户端用。
- 文档建议 PTC 模式；动画可在设置里关；需要精确时机时可开启「允许请求使用系统鼠标和键盘」，之后按需请求授权。

## 2. 设计亮点（来自 dsh-cua-windows README）

1. **按应用授权，再按窗口操作**
   - `cua.getApp(id)` 首次选择某应用会弹授权卡：拒绝 / 允许 / 「记住我的选择」；同一 profile 可保存 Always allow/deny，可在插件页 Ask again 清除。**智能体只能操作已授权的应用**。
   - 授权按“应用身份属性”（AUMID / exe 路径）归类，不按名字/图标/签名；拒绝/撤销必须遵守；重连后要重新选择应用。
   - 应用发现：可见顶层窗口 + `StartApps` 目录（AppsFolder）；`app.getWindows()` 可跨进程；窗口 ID 为不透明 ID。
2. **窗口级的无障碍树 + 元素 ID（ref）**
   - `window.getAccessibilityTree()` 显式读取 UIA 树（默认 2000 节点、深度 25；单次可调）；元素 ID 只在本次快照有效；`showDiff: true` 返回结构/属性/文本通知；节点读失败有占位行与标志；`STALE_SNAPSHOT` 需重新读取。
   - 文档明确：**先读无障碍树再用元素 ID**；不要跨窗口混用元素/快照。
3. **窗口级截图**：`window.getScreenshot()` 只拍该窗口，不读、不替换无障碍树；截图失败时树可能仍可用；坐标是“该窗口截图的像素坐标”（`normalized:true` 为窗口内 0..999）；窗口缩放后重新截图。
4. **输入策略：后台优先、系统输入需批准**
   - 默认 **PostMessage 窗口消息**（不改变焦点、不移动系统指针）；`useSystemInput:true` 才走 SendInput 系统队列，且要求目标窗口在前台（先显式激活或请用户聚焦，再观察）。
   - 动作：click（可带 ctrl/alt/shift/win 修饰）、drag、mouseMove/toggleMouse、pressKey/sendKeyEvent、typeText、paste、scroll；`moveBy` 以窗口客户区中心为起点。
   - **注入前等“安静间隔”**：`show`/`activate`/`useSystemInput` 各有 `quietForMs` 与 `maxWaitMs`（如 activate 1000/4000ms，系统输入 500/1000ms），期间持续检查用户键鼠活动；`USER_ACTIVE` / `INPUT_GAP_TIMEOUT` / `DESKTOP_QUEUE_TIMEOUT` 都会在首次桌面效果前失败，要求后续输入停止。
   - `typeText`、`paste`、`scroll` 在 Windows 总是系统输入；launch 走 activate 策略（可能抢前台）。
5. **窗口活动监视（windows watches）**
   - 读树/截图会启动该窗口的 watch，派发输入会续期（默认 30 秒）；**用户第一次在该窗口按键/点击/滚轮或对等 agent 派发**会“消费” watch；Host 在下一个模型请求前合并提醒（“用户最近动过这个窗口”）。可调 `recentActivityWindowMs` 或关闭。
6. **系统输入总开关与权限 UI**
   - 插件详情里「允许请求使用系统鼠标和键盘」默认开，但真正使用系统输入还会单独请求授权；`cuaAccess.setSystemInputBlocked(true)` 可全局阻断系统输入（后台窗口消息仍可用）。
   - 有明确的权限状态（辅助功能/屏幕录制）、申请入口、revoke、审批重试、会话级应用授权流。
7. **明确的限制**：锁屏/UAC 可能阻止操作；部分系统应用不支持；桌面队列/输入间隔失败要让模型停止而不是盲重试；鼠标加速度/速度影响相对移动；对等 Agent 共享桌面时的调度与“输入归属”问题。
8. **性能/体验**：建议用 PTC 模式（`cua_run_code` 程序一次完成多步）；等动画关闭可加快精准操作；与纯截图坐标相比，UIA 元素 ID 让操作更稳。

## 3. 与 Skydive Flow 的对比

| 维度 | DSH CUA（内置） | 我们的 Skydive Flow |
|---|---|---|
| 入口 | 工具/程序（`cua_run_code`）；模型写 TS 程序 | 语音流式 DSL + 文字胶囊；模型逐行动作 |
| 观察 | 窗口级无障碍树 + 窗口截图；可 showDiff | 整屏截图 + 可选 `look` 再抓；安全门禁用 UIA `probe` 读名称（非元素级操控） |
| 定位 | 元素 ID/ref 或窗口内坐标 | 整屏 0..1000 目测坐标（小按钮易偏） |
| 授权模型 | 按应用授权（会话/记住），拒绝/撤销；系统输入单独开关 | 密码框拦截、高危词确认、`protectedApps`（本次新增）、可选唤醒词；无按应用授权 |
| 输入路线 | 优先后台窗口消息，系统输入需前台+批准+安静间隔 | 全部 SendInput 系统输入；接管暂停（光标>18px/用户输入） |
| 动作 | click/drag/mouseMove/toggleMouse/pressKey/sendKeyEvent/typeText/paste/scroll… | click/move/type/key/scroll/window/launch/overlay（**无 drag/paste/toggleMouse**） |
| 用户活动感知 | 窗口 watch → 下次模型请求前提醒 | 接管→暂停（需“继续”）；无窗口级活动提醒 |
| 跨平台 | macOS + Windows | 仅 Windows |
| 语音/实时 | 无（工具式；由上层 agent 组织） | **有**：持续聆听、partial 提前执行、steer、barge-in、TTS、唤醒词 |
| 教学/指导 | 无 | **有**：overlay 圈点/箭头/文字气泡（v0.2.x） |
| 速度 | 需模型写代码 + 元素读取；但操作稳、轮次少 | 常见命令本地即时 0.1–0.3s；模型任务首 token 1.3–1.5s；视觉目测可能多次失败 |

**结论：两者互补。** CUA 的强项是“稳”（元素级、窗口级、授权与输入安全）；我们的强项是“语音交互与指导/速度”。

## 4. 本次已经借鉴的

- **应用级保护 `protectedApps`（v0.2.2）**：受 DSH CUA“只操作已授权应用”的启发，对密码管理器与 Windows 登录/授权界面直接拒绝键鼠注入，
  并可在设置里追加名单（逗号分隔进程名，`.exe` 可有可无）。默认列表：KeePass/KeePassXC/1Password/Bitwarden/LastPass/Dashlane/Keeper/EnPass/RoboForm/LogonUI/consent/CredentialUIBroker/LockApp。
  - 判定：`type/key` 看前台窗口进程；`click` 看点击点命中的窗口（`WindowFromPoint`）；`scroll` 看光标下窗口；`move/window/launch/overlay` 不注入内容不拦。
  - 命中抛错「检测到受保护应用「xxx」，已阻止 click 操作」；动作失败会显示在状态/事件里。
  - Host：设置 `protectedApps` 在 sidecar hello 与变更时下发 `{"cmd":"protected_apps","apps":"..."}`；反射测试默认列表与追加名单匹配正确。
  - 局限：Web 版密码管理器（浏览器里的 PWA/网页）进程是浏览器本身，无法按此规则区分；只能靠高危确认/密码框焦点拦截。

## 5. 值得继续借鉴（按价值/成本排序）

1. **UIA 元素级定位**（最高价值）：像 CUA 那样“先读无障碍树 → 用元素 ID 指目标 → 点击/输入”，比整屏目测坐标稳得多；可先只做“当前前台窗口”的树 + 简化 ref（如 `el3`），DSL 加 `tree`/`clickref el3`。也可评估直接复用 CUA 能力（见下）。
2. **Drag / 更多动作**：CUA 支持 drag/toggleMouse/paste/相对移动；我们缺 drag（拖文件、选文本、滑块都做不了）。
3. **窗口级观察**：`window.getScreenshot()` 只拍前台窗口/目标窗口（更少隐私暴露、更少 token、坐标更准）；需要让坐标映射以窗口为基准。
4. **后台优先的输入路线**：对支持 UIA 的控件用 Invoke/ValuePattern/Window 消息，减少抢焦点和干扰；只有需要时才系统注入并请求确认。
5. **输入安静间隔 / 用户活动提醒**：注入前等用户安静（如 400ms），以及在用户动过目标窗口后给模型下一次决策附一句提醒（我们现在是暂停接管）。
6. **按应用授权 UI**：首次点击/输入某应用前弹一次「允许操作 记事本？」（会话级/记住），可撤销；我们已有浮窗确认 UI，可复用。
7. **稳定性语义**：快照过期/节点消失/子列表不完整/超时 → 明确要求重新观察而不是盲重试；对等 Agent 共享桌面的队列与输入归属（我们暂时没有）。
8. **复用官方 CUA 的路线（待原型验证）**：MCP 服务器 `dsh --profile cua-mcp` 提供 `cua_run_code`（stdio）；我们可常驻一个客户端进程，把 DSL 动作翻译成 CUA 程序。优点：直接拿到元素级、窗口级、授权、drag；代价：依赖 dsh CLI、`cua_run_code` 每次要执行 TS 程序的延迟、应用授权 UI 流程、模型仍需看图或读树、DSH 版本/接口变化风险。需要先做小原型验证，不要直接替换现有 SendInput 路径。
