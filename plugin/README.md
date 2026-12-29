# Skydive Flow（DSH 插件原型，路线 A）

全双工语音 + 流式桌面操作的 DSH 原型：**Host 实时引擎 + Client 浮层 + 原生悬浮窗 sidecar**。

- 设计：见 [../docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md)（组件、数据流、DSL、NDJSON 协议、里程碑）。
- 进度：M1 引擎与插件骨架；M2 原生 sidecar 联调（见 `native/`、`tools/`）。

## 现在能做什么

- Host 引擎：调用 DSH `ctx.llm.stream`（`reasoningEffort: 'off'`）把模型输出按行即时解析为动作并执行；
  支持流式多动作、转向（steer）、高危 `confirm`、急停、ASR 部分结果提前执行。
- 语音：sidecar 抓到的一整句 WAV 交给 `ctx.speechToText`（本地 SenseVoice / 云端）转写后进入引擎。
- 文本：DSH 窗口右上角的 **Skydive Flow** 胶囊展开后可输入指令。
- 原生 sidecar（`native/SkydiveOverlay.exe`）：全局热键、置顶胶囊、后台收音、能量 VAD、抓屏、SendInput。
- 未包含（里程碑 2–4）：给模型看截图（视觉）、规划/自审双脑、TTS 播报队列、partial 流式 ASR、设置持久化。

## 安装（本地开发）

```powershell
# 1) 编译 sidecar（系统自带 csc，无需 .NET SDK）
powershell -ExecutionPolicy Bypass -File tools/build-native.ps1
# 2) 跑引擎单测
node --test plugin/test/engine.test.mjs
# 3) 在 DSH 里安装本地 bundle：plugin_manager install_bundle target=<本目录>/plugin
```

## 默认热键（sidecar）

- 按住 `Ctrl+Alt+F9` 说话，松开后结束这一句并发送。
- `Ctrl+Alt+F10` 急停（也支持浮窗/DSH 胶囊上的「急停」按钮；浮窗单击可切换持续聆听，拖动可移动）。

## 数据目录

- `~/.dsh-skydive-flow/bin/SkydiveOverlay.exe`：sidecar 的部署运行副本（插件首次加载会自动从包内复制）。
- `~/.dsh-skydive-flow/`：保留给后续设置/记忆。
- DSH Host 日志里以 `[skydive-flow]` 开头。

## 实测备注（2026-12-28，Windows 11 / DSH 0.4.0-rc.1）

- 已实测：DSH 模型流式输出 → 引擎逐行解析 → `skydive_flow_run` 触发 → 原生 sidecar 执行 `move` →
  鼠标精确落到目标物理坐标（300,300 归一化 → 768,480）。
- **已实测语音链路**：合成中文语音 WAV（Microsoft Huihui，16k mono PCM16）经 sidecar 与麦克风相同的
  能量 VAD 切出一个 6.9s 句段 → `audio` 消息 → DSH `speechToText` 转写为
  「把鼠标移动到屏幕正中央，然后说：移动完成。最后结束。」→ 引擎执行 `move(500,500)` → 光标实测
  `(1280,800)`（2560×1600 屏幕正中）并回复「移动完成」。`skydive_flow_voice` 工具可复用此路径做自动化回放。
- **已实测急停**：`wait 9000` 执行中调用 `skydive_flow_stop`，9.5s 后状态仍为 idle、未出现后续回复。
- **已实测转向**：`wait 9000` 执行中再次提交指令，目标被合并为「原目标 + 用户补充/纠正」，立即切换到新决策，
  回复「已转向」。
- 已实测：浮窗 `hello` 握手（窗口显示后才发）、抓屏（2560×1600 JPEG）、全局热键注册（`Ctrl+Alt+F9` / `F10`）。
- 修复：语音语言不再硬编码 `zh-CN`，改为跟随 DSH `speechToText.snapshot().selection.language`
  （硬编码会被 provider 以 `No registered speech provider supports language` 拒绝）。
- 已知环境限制：直接从 DSH 工作区路径运行 native exe 时，`SetCursorPos` 可能返回 `ERROR_INVALID_HANDLE`；
  因此鼠标移动统一改用 `SendInput` 绝对坐标注入，并且 sidecar 从 `~/.dsh-skydive-flow/bin/` 运行。
- 尚未实测：**物理麦克风/扬声器真人说话**与 **全局热键 F9/F10 人工按键**（VAD 与 WAV 输出已用注入同一份
  PCM 的方式验证；waveIn 打开路径已执行）；浮窗内确认按钮；给模型看截图（视觉）；持续帧流；partial 流式 ASR；
  TTS 播报队列；双脑 planner/reflector。

## Agent 工具

- `skydive_flow_run({ text, wait? })`：提交任务（执行中再提交 = steer）。
- `skydive_flow_stop()`：急停。
- `skydive_flow_status()`：查看状态/目标/回复/动作/sidecar。
- `skydive_flow_confirm({ approve })`：回答待确认项（允许/拒绝）。
- `skydive_flow_models({ provider? })`：列出 provider 模型及哪些支持图片输入。
- `skydive_flow_events({ limit? })`：带毫秒时间戳的最近事件（partial/提前提交/动作/state…），核对时序用。
- `skydive_flow_voice({ path, wait?, realtime? })`：把 16k mono PCM16 WAV 文件送入同一语音链路；
  `realtime:true` 时按 100ms/帧 真实语速回放（验证“边说边做”）。

## 开发用 sidecar 命令扩展

- `{"cmd":"feed_wav","id":"...","wav":"<base64 WAV>"}`：把 WAV 的 PCM 部分按 100ms 帧喂给与麦克风相同的
  VAD 状态机并正常发出 `audio` 消息（不占用麦克风，用于测试/回放）。

## M3 进展（同日晚些时候）

- **模型能看截图**：`decide` 先 `ctx.llm.resolveModelInfo()` 检查 `inputModalities` 是否含 `image`；
  支持时把 sidecar 抓到的整屏 JPEG 用 `ctx.attachments.saveImage()` 入库，并以
  `{ type:'image', attachment }` 内容块与文字一起发给模型。当前默认 `deepseek-flash` 支持图片，
  无需额外配置；可用 config 的 `visionModel` / `visionProvider` 指定专门的看图模型；不支持图片时自动退回纯文本并记日志。
  - 实测 1：模型根据截图说出当前页面标题「这是你的净值曲线。」，与 sidecar 抓到的画面一致。
  - 实测 2（视觉定位）：让模型找左上角 Skydive Flow 浮窗中心 → 输出 `move(197,111)` → 光标实测 `(504,178)`。
- **原生浮窗确认**：`confirm` 状态下浮窗变高并绘制提示文案 + 「允许」「拒绝」按钮；
  点击按钮经 `{"type":"hotkey","name":"confirm","approve":bool}` 回到 Host → `engine.approve()`。
  - 实测：模型输出 `confirm 点击按钮确认测试？` → 浮窗显示确认界面（截图核对）→ 实际点击「允许」按钮 →
    任务继续并回复「按钮确认通过」。
- **语音确认 / 语音急停**：Host 在转写后先过语音控制层——`confirming` 状态下的
  「确认授权/确认/允许/同意/…」或「拒绝/不同意/取消/…」直接调用 `engine.approve()`；
  任意时刻整句为「停止/停下/急停/取消任务/中断/stop」等直接 `engine.stop()`，不进模型。
  - 实测：`confirm` 等待中喂入「确认授权。」→ 放行并继续到「已确认通过」；
    `wait 9000` 执行中喂入「停止。」→ 立即回到 idle。
- 新增 Host 工具：`skydive_flow_confirm`、`skydive_flow_models`；`decide` 的 system prompt 现已说明截图与
  0..1000 归一化坐标对应关系。截图通过 DSH attachments 持久化（用于模型输入）。
- 仍未完成：每步动作前重新抓帧 / 持续帧流；真正的“边说边做”流式 partial ASR 与语音打断（当前语音语音句读完再提交）；
  TTS 播报；planner/reflector 双脑；真实物理麦克风与人工热键操作。

## M3 第二阶段（流式 partial + 持续帧流）

- **sidecar 流式 partial**：连续聆听或按住 F9 说话期间，每约 600ms（≥450ms 起）把当前句段快照作为
  `{"type":"audio_partial","wav":...,"ms":...,"utt":N}` 发给 Host，同一句的 partial 经单线程发送队列
  严格按 ms 递增；整句结束仍发 `audio`（带同一 `utt`）。`feed_wav` 也走同一 VAD 并可发 partial。
- **Host 增量转写**：`audio_partial` → 最新优先队列（单在飞）→ `ctx.speechToText` 转写（语言跟随 DSH 选择）→
  `engine.pushPartial(text)`。final（`audio`）到达后，旧 utt 的 partial 结果一律丢弃（`utt <= lastFinalUtt`）。
  转写失败只记一次日志；可用 `partialAsr:false` 关闭。默认配置：`partialCommitMinIntervalMs:900`、
  `earlyMinChars:12`、`earlyActionPattern`（移动/打开/点击/…）避免用半句“改一下。”就触发模型动作。
- **引擎策略**：增长/延续的 partial（去标点后前缀增长）**不重启**正在进行的提前决策，只更新目标
  （`partial_extend`）；内容分叉/修正才 abort 重跑；final 到达时若 early run 刚好已完成并兼容
  （5 秒内），直接采纳为正式目标（`final_adopt`），**不再重复动作**。
- **持续帧流**：`{"cmd":"stream_frames","on":true,"fps":1}` 后 sidecar 每帧截整屏并发无 id 的
  `{"type":"frame","stream":true,"jpeg":...,"w":...,"h":...,"ts":...}`；Host 在引擎进入 deciding/acting
  时自动开启、回 idle/confirming 时关闭；`frameProvider` 优先复用 1.5 秒内的最新流帧，否则按需抓一帧。
  `skydive_flow_status` 会显示已缓存帧数与最近帧龄。
- **实测**：
  - 独立 sidecar：喂入 6.9s 合成语音 → 11 个 partial（500,1100,…,6500ms 严格递增）+ final 6900ms；
    `stream_frames` 3.2s 内收到 3 帧 2560×1600（约 1fps）。
  - 按真实语速回放两句话（A 5.4s + 2.6s 静音 + B 7.8s）：
    B 在 `40.359` partial_commit（“改一下，把鼠标移动到屏幕右。”）→ `41.98` 已执行 `move(998,500)` 并回复
    “右边到了”→ `45.840` 才收到 final，触发 `final_adopt`，无重复动作；期间帧流持续（status 显示缓存帧）。
    上一轮（无采纳优化前）也验证过 A 句的 `move(100,500)` 比 final 早 0.47s，说明提前执行确实发生。
- 引擎单测 11 项全过（新增 partial 门槛/延续不重启/分叉重启/final 采纳 防重复动作）。
- 仍未实现：TTS 播报队列、planner/reflector 双脑、真实物理麦克风与人工热键验收；语音打断目前是
  “final 转写后立刻 steer/stop”（partial 阶段只做提前执行，不做打断）。

## M3 第三阶段（本地 TTS 语音播报）

- **sidecar 内置 TTS**（Windows `System.Speech.Synthesis.SpeechSynthesizer`，.NET Framework 自带）：
  构造时优先选已启用的中文语音（本机为 `Microsoft Huihui Desktop`），也可用环境变量
  `SKYDIVE_TTS_VOICE=<语音名>` 指定；`Rate=1`，输出到默认音频设备。
- **Host 接线**：引擎 `reply`（模型输出 `say`/带文本 `done`）与 `confirm` 提示文本 → sidecar `speak`；
  `final` 新语音、`stopped`、工具/UI 急停、语音“停止”都会发 `speak_stop`；sidecar F9（按住说话）与 F10（急停）
  也会在本地立即 `tts.Stop()`。可以用 `config.tts: false` 关闭播报。
- **打断/回声抑制**：新 `say` 会 `SpeakAsyncCancelAll()` 后重播（不排队）；朗读期间 `TtsMuted` 让连续聆听的
  VAD 暂时忽略麦克风（避免把播报声当用户指令），按住 F9 仍可说话（F9 会先停 TTS 再采集）；朗读结束
  150ms 内自动恢复监听。
- **实测**：`--tts-selftest` 用 Huihui 合成 143,966 字节 WAV 成功；`skydive_flow_run` 模型输出
  `say 语音播报测试成功。` → 事件流出现 `tts started` → `tts done`（约 2.55 秒）；长句朗读（约 60 字）中途调用
  `skydive_flow_stop` → 约 2.03 秒后 `tts done`（被打断）。
- **限制**：未做播报队列（新播报会打断旧播报）；回复超过 240 字截断；声音是否真实可闻取决于默认输出设备，
  工具只能证明 TTS 已开始/完成/被打断；仍缺双脑 planner/reflector 与真机麦克风验收。

## M3 第四阶段（双脑 · 完成自审 reflector）

- **引擎 `reflect` 钩子**：仅对非 early、执行过动作的正式任务，在快速模型输出 `done` 之后触发一次自审：
  先通过 frameProvider 重新抓一帧（发射 `frame(reflect:true)`），再调用 `reflect({text, reply, actions, frame})`；
  事件流出现 `reflect_start` → `reflect`。若自审返回 `OK/done/通过/完成/已确认/无需修正/不用修正` 视为通过；
  否则把返回文本按 DSL 解析并执行（最多 3 条、遇 `done` 结束），有修正时发射 `reflect_fix`。只自审一次
  （`config.maxReflections`，默认 1）；`config.reflect:false` 可关闭。
- **Host `reflectRun`**：用 low 思考（`reflectReasoningEffort: 'low'`）调用同一个视觉模型（支持图片时会附上
  动作后的新截图），system prompt 要求通过只输出 `OK`、漏步才输出后续 DSL；`visionModel/visionProvider`
  同样生效；截图经 DSH attachments 入库（`skydive-reflect.jpg`）。
- **实测**：
  - `把鼠标移动到屏幕左上角 (150,150)` → `reflect_start` 15:09:23.618 → 自审返回 `done`（已兼容为通过）
    15:09:25.631，无多余动作，回复「已到左上角」。
  - 修正正则后 `把鼠标移动到屏幕正中央 (500,500)` → `action_done` 15:09:50.972 → `tts started/done`
    (50.992/52.652) → `reflect OK` 15:09:53.825 → `done`，自审约增加 2.85 秒。
- **尚未做**：前置 planner（拆解/后台规划/重规划）、多步视觉闭环（每步动作后自动重新抓帧继续决策）、
  真实麦克风/人工热键验收。

## M3 修正：真机麦克风/热键问题排查（2026-12-28 深夜）

- **真实麦克风回调 bug（已修）**：
  1. `OnWave` 里把 waveIn 的回调消息写成了 `0x3C2`，正确值是 `MM_WIM_DATA = 0x3C0`——导致真实采集帧全部被丢弃
     （诊断里 frames=0）；改用 `0x3C0`。
  2. 重新挂缓冲时清掉了 `dwFlags`（含 `WHDR_PREPARED`），`waveInAddBuffer` 失败 → 只收到前 8 个缓冲就停；
     改为保留 flags 直接 `waveInAddBuffer` 并记录失败码。`waveInStart` 结果也写进日志。
- **F9/F10 手感改进**：
  - **轻点 F9（<350ms）**：切换为持续聆听（不用一直按住），VAD 自动断句；再按 F9 或点浮窗停止。
  - **按住 F9（≥350ms）**：按住说话，松开提交这一句（原行为）。
  - 浮窗单击仍然切换持续聆听；状态文案改为「待命 · 按 Ctrl+Alt+F9 说话」/「持续聆听中 · 再按 F9 或点此停止」/「聆听中 · 松开结束」。
  - **StopContinuous 现在会先 FinishLocked 提交正在进行的一句再关麦**（之前直接丢弃：点了 2.1 秒的聆听窗口里说的话会丢）。
- **新增诊断**：工具 `skydive_flow_diag`（热键是否注册、麦克风 opened/continuous/inSpeech、音频帧数、有声帧数、
  rmsPeak/rmsLast、已切句数、partial 数、TTS 状态）与 `skydive_flow_listen({on})`；sidecar `{"cmd":"diag"}`；
  sidecar 日志（mic started、hotkeys 等）也进事件流（`sidecar_log`）。
- **实测定位结果**：修复后持续聆听时能稳定收到音频帧（约 100ms/帧，帧数 67→249 正常增长），但 **RMS 恒为 0**；
  独立最小 waveIn 程序（16k 单声道/48k 立体声）并行播放同一段声音时同样只读到 ~0.0000–0.0001（阈值 0.022）。
  Windows 麦克风隐私：HKCU/HKLM `microphone` 均为 `Allow`，`NonPackaged` 也为 `Allow`；系统只有 1 个录音设备
  「麦克风阵列 (适用于数字麦克风的英特尔® 智音技术)」。结论：**代码链路已通，当前系统麦克风输入是静音**（硬件静音键/遮挡/
  驱动/默认输入选择），需要用户在系统里恢复麦克风输入后重试。

## M3 修正：点击浮窗/自审超时/坐标校验（2026-12-28 更晚）

- 用户实测（15:23:27）事件流：轻点浮窗确实启动聆听（`click_toggle` + mic started），真实麦克风识别出
  「把当前页面最小化。」（partials 8 个、RMS 峰值 0.0544、有声帧 21 → 物理麦克风工作正常）。
  但快速模型点击 `(890,20)` 没有点中最小化按钮，随后自审耗时约 7.8 秒并输出了非规范格式
  `click x=1482 y=19 button=left count=1 done`（被引擎忽略）→ 用户观感是“没反应/反应慢”。
- 修复：
  - 自审超时 `config.reflectTimeoutMs`（host 默认 **4000ms**）：超时则跳过自审并记录 `reflect (超时，跳过自审)`，
    运行立即结束；浮窗/DSH 胶囊/状态增加 `reflecting`（自审中…）。
  - 坐标校验：`parseXY` 只接受 **0..1000** 归一化坐标，越界坐标直接拒绝（防止点到屏幕外）。
  - DSL 解析容忍 `click x=512 y=500 button=left count=2` 这种 key=value 写法（坐标仍须在 0..1000）。
  - 快速模型与自审提示词强化：坐标必须是 0..1000 归一化整数；窗口控制按钮通常在右上角标题栏；自审修正格式示例
    `click 512 500`，禁止 `x=`/`button=`/JSON/markdown。
  - 引擎单测增至 **14 项**（含越界坐标拒绝、key=value 解析、自审超时）。

## M3 调优：让回复更自然、减少无谓动作与等待

- **默认关闭完成自审**：`reflect` 现在只有显式 `config.reflect: true` 才启用（仍保留 hook、单测与超时 4s）。
  实测每个动作后不再额外等 2.6–4 秒；`state idle` 随 `done` 立即出现。
- **提示词收紧**（SYSTEM_PROMPT）：
  - 只有用户明确要求操作电脑才执行动作；闲聊/抱怨/评价/提问/测试反应 → 只 `say`（≤20 字）→ `done`，禁止“试探性点击”。
  - 除非用户明确要求输入文字，否则禁止 `type/key` 往输入框写自己的回复/解释/元话语，禁止主动点输入框/Ctrl+A。
  - 回复 ≤20 字、口语化、不复述、不自述过程；拿不准是否指令时按对话处理。
- **实测**：
  - `skydive_flow_run("完全不像。")` → 回复「哪里不像？说说具体哪块不对。」，**0 个动作**。
  - `把鼠标移动到屏幕正中央 (500,500)` → `move(500,500)` → 回复「到了」→ `done`/idle，**无 reflect 等待**，TTS 约 1.2s 结束。

## M3 夜间推进：多步视觉闭环（look）

- **DSL 新增** `look [备注]`（别名 `see`/`again`）：表示“本批动作做完了，需要看新画面再继续/确认”，**不是**任务结束。
  引擎遇到 `look` 会：结束当前决策流 → 重新抓一帧（发 `frame {round}`）→ 发 `observe {round, note}` →
  带着 `round / 已执行动作 / 上一轮备注 + 最新截图` 再次调用模型决策，直到模型输出 `done`、达到
  `maxVisualSteps`（Host 默认 **4 轮**；early 提前执行不循环）或出错/急停；达到上限发 `observe_limit` 后结束。
- **Host `decide` 新上下文**：`round`、`actions`（之前已执行的最后 16 个动作）、`note`（上一轮 look 备注）会写进提示词；
  SYSTEM_PROMPT 说明 `look` 与 `done` 的区别，建议多步任务每轮 1~3 个动作后 `look`，避免在旧截图上盲点。
- **引擎**：`_executeRun` 重写为外层“观察轮次”循环；`parseActionLine` 支持 `look/see/again`；单测增至 **16 项**
  （`look` 触发新帧/第二轮决策直到 done；`maxVisualSteps` 封顶会发 `observe_limit`）。
- 注：本段在夜间完成，仅用模拟 actuator/frameProvider 的单测验证，**未在真实桌面执行**（避免打扰用户）。

## M3 夜间推进：打断（barge-in）改进

- **播报中单击浮窗 / 按 F9**：优先只打断 TTS 播报并确保处于持续聆听（若之前闭麦则自动开麦并同步
  `click_toggle on`）；不再像以前那样把持续聆听误关掉。
- **partial 阶段短口令**：Host 在 partial 转写结果上立即识别：
  - `停止/停下/停/急停/取消任务/取消/算了/中断/stop` → `engine.stop('voice')` + `speak_stop`；
  - `confirming` 时的 `确认授权/确认/允许/同意/可以/好的/好/行/是/yes/ok` → `approve(true)`，
    `拒绝/不允许/不同意/取消/不行/不用/否/no` → `approve(false)`；其他语音在确认期间忽略。
  不必等完整 final（约省 0.65s 静音窗口）。
- 仍待做：播报/执行期间的**声学**自动打断（无热键/点击时用 VAD+AEC 判别人声）；目前无热键时需等 TTS 结束或点击/F9。

## M3 夜间推进：用户接管（暂停 / 恢复）

- **sidecar 自动接管检测**：引擎处于 `acting` 时，每 150ms 检查（以合成动作完成时刻为基线，500ms 内不判定）：
  - 光标移动累计超过 18px，或
  - `GetLastInputInfo` 显示最近 400ms 内有新的键鼠输入且晚于合成输入 120ms 以上
  → 发 `{"type":"hotkey","name":"takeover"}`（每次任务只发一次，状态离开 acting 后复位）。合成动作完成后调用
  `NoteSyntheticAction()` 更新基线（UI 线程同步执行期间定时器不会误判）。
- **引擎**：新增 `pause(reason)` / `resume()` / `snapshot().paused` / `paused` 事件；`pause` 中止当前决策流与待确认项、
  保存 `{goal, actions(最后16个), reply}`，状态 `paused`；`resume()` 带原目标 + “用户已手动接管过…此前已执行的动作” +
  最新截图重新决策（不重放旧动作）；`stop()`/新任务会清除暂停状态。单测 17 项（含 pause 中止 + resume 上下文）。
- **Host**：hotkey `takeover` → `engine.pause('takeover')`；事件 `paused` → 浮窗/胶囊显示 `已暂停 · 用户接管`，
  TTS 停止；语音“继续/恢复/继续任务/接着做/resume”（partial 或 final）→ `engine.resume()`；
  新增工具 `skydive_flow_resume`（其它语音在暂停时仍按新任务处理）。浮窗新增 `paused` 文案。
- 夜间仅用单测/编译验证，未在真实桌面做人为接管测试。

## M3 夜间推进：安全门禁 + 设置持久化

- **密码框本地安全门禁（sidecar）**：执行 `type` / `key` 前用 UIA `AutomationElement.FocusedElement.Current.IsPassword`
  检查焦点；命中则拒绝并返回「检测到焦点在密码/敏感输入框，已阻止键盘输入」（查询失败不拦截）。csc 增加
  `UIAutomationClient/UIAutomationTypes/WindowsBase` 引用。现有的 `confirm` 强制确认、F10 急停、用户接管暂停继续生效。
- **设置持久化（`~/.dsh-skydive-flow/config.json`）+ 新工具 `skydive_flow_settings`**：
  - 启动时读取并合并（插件 config 显式键优先）；`skydive_flow_settings({set:{...}})` 运行时应用并写盘，不传 `set` 返回当前设置；
  - 可设键：`tts、partialAsr、reflect、reflectTimeoutMs、maxVisualSteps、earlyMinChars、earlyActionPattern、language、
    reasoningEffort、reflectReasoningEffort、visionModel、visionProvider、maxActionsPerRun、partialCommitMinIntervalMs`；
    数值/布尔自动校验；运行中同步到引擎（`maxVisualSteps/earlyMinChars/earlyActionPattern/reflectTimeoutMs/...`、`reflect` 开关）。
- 夜间仅编译/单测验证；密码框拦截需真实焦点场景才能实测。

## M3 后续：设置面板（DSH 胶囊内）

- Client `FlowPill` 展开卡片底部新增折叠的 **「设置」** 区（`<details>`）：
  - 开关：`语音播报`(tts)、`流式识别（边说边做）`(partialAsr)、`高危操作需确认`(safetyGate)、`完成后自审（较慢）`(reflect)；
  - 步进器：`视觉轮数上限`(maxVisualSteps 1..8)、`提前执行最少字数`(earlyMinChars 4..30)，到边界自动禁用 −/+；
  - 每次操作调用 RPC `set-settings`，Host 用 `persistSettings` 应用到运行时并写盘；状态轮询（每 0.8s）自动刷新显示。
- Host：`snapshot` 增加 `settings: effectiveSettings()`；RPC 新增 `settings`（只读）与 `set-settings`（写 + 返回带新设置的完整快照）；
  `skydive_flow_settings` 工具改为复用同一份 `persistSettings/effectiveSettings`，消除重复逻辑。
- 设置校验：`maxVisualSteps` 夹到 1..8、`earlyMinChars` 夹到 4..30（四舍五入）；布尔键容忍 `"false"`/`0`/`""` 为 false。
- 测试：新增 `plugin/test/client.test.mjs`（5 项，极简 React 渲染器直接执行 `FlowPill()`）：胶囊收起/展开结构、
  4 个开关 + 2 个步进器、点击发出的 `set-settings` RPC、边界禁用、旧 Host 缺 `settings` 时不崩。引擎单测仍全过。

## M3 后续：本地高危操作门禁（UIA 目标探测 + 输入后回车兜底）

- **sidecar**：新增只读命令 `{"cmd":"probe","x":..,"y":..}` / `{"focus":true}`（以及 Host 诊断工具 `skydive_flow_probe`）：
  `AutomationElement.FromPoint` / `FocusedElement` 读取目标的可访问名称、控件类型、类名；无名时向上找最多 3 层父元素。
  不移动鼠标、不激活窗口。实测：焦点/坐标探测均可用（原生控件可读到名称）。
- **引擎**（`plugin/engine.js`）：
  - 导出 `assessRisk(name)` / `looksLikeMessageInput(name)` / `RISK_WORDS`；高危词中英文两份（删除/移除/卸载/格式化/清空/重置/
    支付/付款/下单/发送/发布/购买/转账/注销/退出登录/关机/重启/授权…；delete/remove/uninstall/format/reset/pay now/send/publish/
    post/submit/refund/sign out/shutdown/restart/confirm delete…），中文取最长命中，英文整词匹配；
  - 构造参数新增 `guard` 钩子：每个 click/key 等动作执行前调用；返回 `{risky:true,label,text}` 时引擎**自动进入 `confirming`**，
    弹出用户确认（浮窗/胶囊/语音「允许/拒绝/确认」都可用），允许后仅给该动作对象加 `safetyApproved:true`，发 `safety_approved` 事件；
    拒绝则回复「已取消」并结束本次运行；等待确认期间 `stop/pause` 可立即中止；guard 抛错或超时（宿主探测 1.8–2.5s）**放行**并记录日志。
  - 单测增至 **21 项**（风险词匹配、确认后放行并带标记、拒绝取消、非高危直接执行、guard 失败放行、确认中 stop 中止）。
- **Host `safetyGuard`**：
  - `click` → 探测归一化坐标处的 UIA 名称，命中风险词即转确认；
  - `key enter/return/space`（单键）→ 探测当前焦点控件名称；聊天/消息类输入框上按回车/空格也会确认；
    另加**不依赖 UIA 的兜底**：若紧邻的前一个动作是 `type` 且有非空文字、现在按回车 → 强制确认“可能会发送/提交”
    （覆盖 Chromium/Electron 网页内容探测不到按钮名的情况）；
  - 开关：设置 `safetyGate`（默认 true，可关闭）。
- **已知限制**：Chromium/Electron 窗口（浏览器、DSH 自身等）的 UIA `FromPoint` 常返回文档级 Pane/Group 而不是具体按钮，
  这类界面的点击主要仍靠模型主动 `confirm` + 本条“输入后回车”兜底；原生 Win32/WPF 控件可读到按钮文字。

## 行协议（模型输出）

`click x y` / `click right x y` / `click double x y` / `move x y` / `type 文本` / `key ctrl+c` /
`scroll dx dy` / `wait ms` / `say 文本` / `confirm 文本` / `done [文本]`；坐标 0..1000 归一化。

## M3 后续：速度优化（2026-12-29，对照公开插件 dsh-skydive-win）

- 调研结论（仅读 npm 源码包，不重新安装）：公开插件的“快”主要来自本地即时通道（`instant.mjs`：常用口语命令直接执行、
  开始菜单/桌面快捷方式索引、应用使用记忆）、常驻原生辅助进程（窗口/前台切换 8–186×）、常驻 agent-desktop MCP 会话、
  回合后预热子进程（把约 8 秒冷启动挪进用户思考时间）、chat/action 意图前置分流、SenseVoice 本地流式识别 + 云端校正 + 2.5 秒本地兜底；
  其 README 也明确模型往返本身不会被缓存加速。详见 `../docs/SPEED.md`。
- 我们新增：
  - `window minimize|maximize|restore` / `launch <base64url .lnk>` 动作；sidecar Win32 `GetForegroundWindow/ShowWindow`、
    `Process.Start`（launch 只接受 .lnk 或 System32 白名单工具 exe）。
  - `buildInstantPlan`（窗口控制、显示桌面、鼠标锚点、寒暄）、`extractAppLaunchQuery` + `pickAppShortcut`
    （开始菜单/桌面/内置系统工具；精确/前缀优先，中文泛化词不做包含匹配，仅 ASCII 查询做包含兜底）。
  - Host 本地索引：后台异步预热 + stale-while-revalidate（5 分钟 TTL）；`instantHint` 让引擎对即时指令跳过抓屏。
  - sidecar：SilenceMs 650→450、PartialEveryMs 600→400、PartialMinMs 450→300；Host 默认 partialStableMs 300、
    partialCommitMinIntervalMs 700、earlyMinChars 10。
  - 时延：`metric` 事件（prepare / ttft(instant|model) / instant / act），`status` 显示最近一次触发→首 token→首动作→完成。
- 实测（本机单次样本）：即时寒暄 0ms 首 token / 121ms 完成；即时移鼠标到中央 0ms / 82ms / 137ms；
  “打开记事本”即时启动 0ms / 4ms / 251ms；模型聊天 1405ms 首 token（准备 63ms）；模型+截图 1315ms 首 token（准备 40ms）。
- 单测增至 **30 项**（引擎 25 + Client 渲染 5）。

## 后续：确认态与“第二句话”延迟修复（2026-12-29 凌晨，v0.1.2）

- 现象：用户反馈“给一个指令 → 它返回确认 → 第二句很慢”。当时事件缓冲里（重载后）只看到：模型把一句识别成「八数标。」后反问 → 用户第二句 16 秒后以 `asr_empty` 结束 → 用户手动停止聆听；更早那次“确认”的事件已被插件重载清掉，没能对上。
- 代码审查发现的问题与修复：
  - `confirming` 状态下非“允许/拒绝”的 final 语音此前被**直接忽略**（只能等 120 秒超时）：现在 final 若是新指令/更正 →
    `engine.stop('superseded')` 放弃旧待确认任务，再把新文本作为**全新目标**开跑（不合并旧目标）；`取消/算了/不用了/不要了`
    等补进拒绝词，`继续/执行/确定/是的/对/没问题` 等补进允许词。partial 仍只认允许/拒绝（半句话不误触发）。
  - 任何渠道回答确认（浮窗按钮/胶囊/语音）后立刻 `speak_stop`，不再让确认提示的 TTS 继续占着“播报时静音”的麦克风。
  - 确认提示的朗读文本截断到 ≤40 字（屏幕仍显示全文），不含“允许/拒绝/确认”字样时追加“请说允许或拒绝。”，缩短 TTS 静音窗口。
  - final 转写优先：收到整句 `audio` 时 abort 正在进行的 partial 转写并丢弃过期 partial，避免第二句的 final 和过期 partial 抢识别服务。
  - 诊断：新增 `audio`（整句到达）、`transcript`/`asr_empty` 带 `tookMs`、`partial.tookMs`、`confirm_answer`（overlay/ui/voice_partial/voice_final）、
    `confirm_superseded` 事件；events 工具显示 `asr=xxms`。
- 实测：TTS 播报约 2–3 秒期间（开启连续聆听）78 帧中仅 1 帧过阈值、`rmsPeak=0.0272`（阈值 0.022）→ 回声较低；
  “播报时直接说话打断”（声学 barge-in）具备实现条件，但本版仍保持播报时静音，打断需点浮窗或按 F9。
- 单测增至 **32 项**（引擎 27 + Client 渲染 5）。

## 后续：停止口令 / 控制语音被重复提交 / 识别兜底（2026-12-29 00:3x，v0.1.3）

- 用户反馈“说停止后它停下，但怎么点都不能再输入；语音识别精度也待提高”。事件日志（00:23–00:24）显示：
  - 说“停止，停。”时 partial 命中停止，但随后的 final “停止，停。”不在原停止词表中 → 被当成新指令送进模型 →
    模型回“已停止。”+ TTS 约 1.5s（播报静音吞掉下一句）；同晚 partial “拒绝” 的 final “拒绝。” 也被再次送进模型（多一轮模型 + 3.6s 播报）。
  - 停止后聆听仍开着；用户点黑窗反而把聆听关掉，再点才开，状态容易错位。
  - 识别质量：出现半句（“帮我把第。”→“帮我把地支。”“帮我打开。”）与 600–1100ms 语音的 `asr_empty`；`SilenceMs=450` 偏激进。
- 修复：
  - `isStopCommand(text)`：容忍“停止，停。”“停一下”“停下来吧”“停停停”“别动了”“不要继续了”等；整句必须只有停止含义
    （“停止播放音乐”“停车”不算）。
  - **控制语句消费**：同一条语音（同一 utt）若 partial 已被当停止/允许/拒绝/继续处理，final 直接忽略（`final_ignored`）——不再多跑一轮模型和播报。
  - 语音停止现在同时**关闭持续聆听**回到待命（下次点黑窗/F9 是重新开始聆听，状态不再错位）；F10 / 胶囊急停保持原行为（只停任务）。
  - VAD：`SilenceMs` 450→600ms、`MinSpeechMs` 200→250ms；partial 仍 400ms / 首个 300ms。
  - ASR：final 为空且音频 ≥400ms → 等 150ms 重试一次；仍为空且同句有 partial → 用 partial 兜底（`asr_partial_fallback`）；
    `transcript` / `asr_empty` 带 `tookMs` 与 `retried`。
  - 新设置 `asrProvider`（留空=跟随 DSH；可强制 deepseek-asr / sensevoice-local）与 `language`（留空跟随 DSH；如 zh）；
    首选 provider 失败自动回退 DSH 默认（60 秒冷却）；`skydive_flow_diag` 显示当前 STT selection 与各 provider 支持的语言。
- Provider A/B（本机、合成语音经真实语音链路）：
  - deepseek-asr：「请用一句话鼓励我，不要操作电脑。」识别完全正确，`asr=645ms`；
  - sensevoice-local：另外两句（“把鼠标移到屏幕正中央。”“请用一句话鼓励我，不要操作电脑。”）也都识别正确，但 `asr=3801ms`
    （首句含加载）、`3027ms` → 本机本地 provider 慢约 5 倍，默认仍跟随 DSH（deepseek-asr），本地仅作可选。
- 实测停止流程：合成“停止，停。”按真实语速送入 → 识别 `停止。` / `停。` → `voice_stop` → `hotkey click_toggle off`
  （无模型调用、无 `final_ignored` 复发），随后 `listen on` 成功恢复 `listening=true`。
- 单测增至 **33 项**（引擎 28 + Client 渲染 5）。

## 夜间推进（2026-12-29 凌晨，v0.2.0）：声学 barge-in + 屏幕叠加指导层

- **声学 barge-in（播报时直接说话打断）**
  - `MicCapture` 在 TTS 播报静音期间仍算 RMS：新增 `SkydiveFlow.BargeDetector`（门槛 0.055、需累计 200ms、短暂回落按 1.5× 衰减），
    高于门槛持续约 0.2s → `BargeRequested`；150ms 的 tts 计时器检测到后 `tts.Stop()` → 保持/恢复持续聆听 → 发 hotkey `barge_in`。
  - 检测期间的音频**丢弃、不送识别**（不转录 TTS 内容，不会把自己的播报当指令）；停播后的下一帧才进入正常 VAD，
    所以用户抢话的开头可能丢约 0.2–0.4s——无回声消除下的安全折中。
  - 实测回声：开麦连续聆听、TTS 播报 2–3 秒期间 78 帧中仅 1 帧过 0.022、`rmsPeak=0.0272` → 门槛 0.055 留了 2 倍以上余量。
    反射单测：回声 0.027×50 帧不触发；0.10×2 帧触发；单帧 0.08 尖峰+安静不触发；0.06×3 帧触发；0.06/0.02 交替不触发。
  - 新设置 `bargeIn`（默认 true）；Host 在 sidecar hello 与设置变更时下发 `{"cmd":"barge_in","on":...}`；diag 显示开关；Client 设置面板新增「播报时可直接说话打断」。
  - **未在真实扬声器 + 真人语音下验证**（用户在休息，不能外放）：下次实测后再调门槛/时长；若回声自触发可在设置里关。
- **屏幕叠加指导层**
  - DSL 新增：`point x y [说明]`、`circle x y [说明]` / `circle x1 y1 x2 y2 [说明]`、`arrow x1 y1 x2 y2 [说明]`、`label x y 文本`、`clear`。
  - sidecar 新增 `OverlayCanvas`（全屏置顶、`WS_EX_TRANSPARENT` 鼠标穿透、`WS_EX_NOACTIVATE` 不抢焦点、TransparencyKey 透明）；
    红圈 + 白描边 + 中心红点；深色文字气泡（微软雅黑粗体、白字、黄边）；箭头带箭头头部；椭圆可圈矩形区域；最多 30 个标注。
  - Host：actuator 把 overlay 动作交给 sidecar；安全门禁**不检查 overlay**（纯展示）；System Prompt 增加命令说明与指导模式规则
    （“教我/在哪里/指给我看”→只用标注 + 一句 say，不替点；新讲解先 clear；说“清除标注”输出 clear）。
  - 自动清除：执行 click/type/key/scroll/window/launch 等真实操作前清掉旧标注；`clear`、F10、语音“停止”、胶囊急停也清。
  - 验证：`--overlay-selftest` 离屏渲染成 PNG 检查；模型实际输出 5 行 DSL 在真实桌面画出标注并截图核对（「界面标注测试」「屏幕中央」「这里」三处 + 红圈/红点），
    `clear` 后再截图确认无残留。测试时关闭了 TTS、无鼠标移动。
  - 引擎：parseActionLine 支持 overlay（0..1000 校验；label 必须有文字；arrow 必须 4 个坐标）；单测 +2（解析、经 actuator 且不触发 safety confirm）。
  - 新增 Agent 工具 `skydive_flow_overlay`（op=point|circle|arrow|label|clear，直接画/清除，不移动鼠标不点击）；用于 DSH 内直接演示或测试。
- 单测增至 **35 项**（引擎 30 + Client 渲染 5）。

## 夜间推进续（2026-12-29 凌晨，v0.2.1）：标注隔离 / 唤醒词 / 调研

- **标注不进截图**：`OverlayCanvas.OnHandleCreated` 调 `SetWindowDisplayAffinity(Handle, WDA_EXCLUDEFROMCAPTURE=0x11)`（Win10 2004+）；
  实测：标注存在时用 `CopyFromScreen` 截图看不到标注，标注本身仍在物理屏幕上显示。模型的下一张截图不会拍到自己画的圈/气泡。
- **可选唤醒词**：`stripWakeWord(text, wakeWord)`（忽略空格标点大小写）；设置 `wakeWord` 后，连续聆听里**只有以它开头的新指令才执行**
  （被忽略的记 `wake_ignored` 事件）；“停止、允许/拒绝、继续”等控制口令无需唤醒词；确认待定时也只有带唤醒词的新指令才能取代旧任务。
  留空=关闭（默认）。实测：合成“打开记事本”（无唤醒词）→ transcript 后 `wake_ignored`，没有启动应用；合成“小天，你好”→ VAD 分成“你好。”（忽略）与“小天，你。”→ 去掉唤醒词后 final“你。”进入模型回复。
- **新工具** `skydive_flow_overlay`：op=point|circle|arrow|label|clear，直接画/清除标注（不经模型、不移动鼠标）；已实测画点与清除。
- **正版调研**：`docs/research/skydive-genuine-notes.md`（子代理完成；官方发布页/Help Center/GPT-6.1 Terra 系统卡附录 + 第三方拆解，每条附 URL；8 条可落地建议）。
  要点：正版默认不语音播报（“沉默的搭档”）→“播报时插话”是 *我们* 的 TTS 场景；官方未公布 ms/帧率/token；第三方称 30fps H.264/WebRTC、推理步约 0.25s（未证实）；
  安全：发送/永久删除前“请审阅+暂停几秒”，系统卡两级同步安全检查（probe→推理系统，表15 召回率），红队 24 项重测仍有 6 完整+2 部分复现；不保留音视频/不训练，flag 时可能保留文字记录/屏幕摘要/动作记录（第三方称 30 天，未核实）。
  风险：Acoustic Cascade（未经同行评审）称会议音频 2.6s 触发打开网页，正版无公开声纹校验 → 我们的连续聆听同样有环境人声/注入风险；
  本次用“可选唤醒词”缓解（默认关闭），更彻底需声纹/回声消除/场景模式。系统卡细节见笔记（deploymentsafety.openai.com/gpt-6-1-terra/skydive）。
- 单测增至 **36 项**（引擎 31 + Client 渲染 5）。

## 借鉴 DSH 内置 CUA：受保护应用（2026-12-29，v0.2.2）

- 读了 DSH 内置「自动电脑操作」（CUA）的官方文档与本机 `dsh-cua-windows` README，笔记在 `../docs/research/dsh-cua-notes.md`。
  CUA 的核心设计：按应用授权（会话/记住，拒绝可撤销）、窗口级无障碍树 + 元素 ID、窗口级截图、后台窗口消息优先 + 系统输入需前台且受安静间隔/审批约束、
  drag/toggleMouse/paste 等完整动作、窗口活动 watch → 下一次模型请求前提醒用户动过该窗口。
- 本次先借鉴“只操作已授权应用”的思想，加**应用级保护**（sidecar `Actions`）：
  - 默认拒绝向以下窗口注入 `type/key/click/scroll`：KeePass、KeePassXC、1Password、Bitwarden、LastPass、Dashlane、Keeper、EnPass、RoboForm、LogonUI、consent、CredentialUIBroker、LockApp。
  - 设置 `protectedApps`（逗号/分号/空格分隔进程名，`.exe` 可有可无）可追加；Host 在 sidecar hello 与设置变更时发 `{"cmd":"protected_apps","apps":"..."}`。
  - 判定：`type/key` 看前台窗口（`GetForegroundWindow`→PID→进程名）；`click` 看目标点窗口（`WindowFromPoint`）；`scroll` 看光标下窗口；`move/window/launch/overlay` 不注入内容、不拦。
  - 命中抛错「检测到受保护应用「xxx」，已阻止 click 操作」并记录为动作失败；浏览器里的网页版密码管理器进程是浏览器本身，无法按进程拦截（靠确认/密码框焦点拦截）。
  - 反射单测：KeePass/1Password/Bitwarden/LastPass/LogonUI 命中、msedge/notepad/WeChat 不命中；追加 `notepad, Calc.exe；微信` 后均命中（含大小写、`.exe`、中文）；清空后 restores。
- 未做（下一步候选，详见 `docs/research/dsh-cua-notes.md` §5）：UIA 元素级 ref、drag/paste/toggleMouse、窗口级截图与坐标映射、输入安静间隔、窗口活动提醒、按应用授权弹窗。

## “最小化桌面”只收当前窗口 + 恢复刚刚最小化的窗口 + 禁止只说不做（2026-12-29 上午，v0.2.3）

- 用户反馈：让“最小化桌面”时全部窗口都被最小化；随后模型在**没有执行任何动作**的情况下回复“已最小化”，感觉被骗。
  - 事件（01:51）：用户话里“最小化桌面”不在本地即时表 → 交给模型；模型按“显示桌面”的含义输出了 `key win+d`（或等价），收起全部窗口；
    之后用户说“不是最上次的。”（应为“最上层”）→ 模型仅 `say`“现在桌面只有 DeepSeek Harness 这一层窗口，已最小化。”，这一段**没有任何 action 事件**。
- 修复：
  - 本地即时：`最小化桌面`、`把桌面最小化`、`把桌面上的窗口最小化`、`最小化最上层窗口`、`把最上面的窗口最小化` → `window minimize`（只最小化当前前台窗口）；ASR 把“窗口”误识别成“窗/创”（如“最小化这窗”）在明确“最小化这/当前…”时也接受；
    `显示桌面`、`最小化所有窗口`、`收起全部窗口` 等才 `key win+d`（收起全部）。`最上层/最上面/前台/活动/桌面上的` 等说法也支持最大化/还原。
  - **恢复刚刚最小化的窗口**（用户反馈：最小化当前界面后，“把刚刚最小化的界面打开”做不到第二步）：
    - 本地即时：`把刚刚最小化的界面打开`、`打开刚才最小化的窗口`、`把刚才的窗口恢复`、`把刚刚最小化的那个窗口重新打开`、`把刚才最小化掉的窗口恢复`、`把刚刚最小化的界面再打开` 等 → `window restore_last`；
      也接受省略“打开”的残句（`把刚刚最小化的窗口`、`刚刚最小化的界面`、`最小化的窗/创`）；`最小化这个窗口`/`最小化当前窗口` 仍是 `window minimize`。
    - sidecar：`WinEventHook(EVENT_SYSTEM_MINIMIZESTART)` 跟踪最近被最小化的窗口句柄（任何来源：我们/模型/用户手动），`window minimize` 与 `key win+d` 也会显式记录；`window restore_last` 恢复最近那个句柄并激活到前台（`AttachThreadInput` + `SetForegroundWindow`/`SetFocus`，`SwitchToThisWindow` 兜底）。没记录时兜底：桌面上只有一个最小化窗口就用它。
    - 明确要求全部恢复（`恢复所有最小化窗口`、`把所有最小化的窗口都打开`）才 `key win+shift+m`。
    - 实测（10:05）：`最小化当前窗口` → `window minimize -> hwnd 265194`；`把刚刚最小化的界面打开` → `window restore_last -> hwnd 265194 fg=265194`，窗口从最小化恢复且回到前台。测试时 TTS 临时关闭，事后恢复。
  - 引擎/宿主提示词新增：禁止无动作却声称完成；直接命令直接执行（只有明确“教我/指给我看/演示”才用标注讲解）；`window minimize` 与 `key win+d` 的区别。
  - Host `enforceHonestCompletion`（done 事件）：仅对**明确的动作请求**（`looksLikeActionRequest`，排除“怎么/如何/教我/演示…”）、**非 early**、
    且本轮没有任何实际桌面动作（`click/move/type/key/scroll/window/launch` 都算；`say/overlay/wait/confirm` 不算）而回复声称完成（`looksLikeCompletionClaim`）：
    1) 记录 `claim_blocked`，自动纠偏重试一次（在原目标后附 `[系统校验]`，提示直接输出实际动作、不要只说不做）；
    2) 重试后仍只说不做 → 把回复改为实话“没有实际执行任何桌面操作…”、覆盖播报、记录 `claim_corrected`，`claim_retry` 记录重试。
  - 单测 +3（39 项，引擎 34 + Client 5）：即时最小化措辞、恢复刚刚最小化的窗口（含 ASR 残句/不误判“最小化这个窗口”）、动作请求/完成声称分类（含 01:51 那条真实假回复）。

## 单一输入入口：DSH 在前台时隐藏左上角悬浮条（2026-12-29 晚，v0.2.4）

- 用户反馈“左上角、右上角各有一个输入窗口，是不是 Bug”。排查：
  - 不是重复进程：当时只有一个 `SkydiveOverlay` 进程、一个可见的 `Skydive Flow` WinForms 窗口（左上角）。UIA 显示 DSH 右上角还有客户端胶囊/展开面板（“Skydive Flow 待命”、输入框“输入桌面指令…”），两者是**设计上的两套 UI**：
    - 左上角原生悬浮条：全局置顶、点击切换持续聆听、显示语音/TTS/确认状态；
    - 右上角 DSH 胶囊：文字指令、开始/停止聆听、急停、允许/拒绝、事件/动作日志、设置面板。
  - 同时显示确实让人误以为是重复 Bug。
- 修复：sidecar `OverlayForm` 增加 400ms 前台检测（`Actions.IsDshWindow`）：前台进程为 `DeepSeek Harness`（桌面端）或窗口标题含 `DeepSeek Harness`（浏览器里的 DSH 页面）时 `Hide()` 左上角悬浮条；否则 `Show()`。因此：
  - 在 DSH 里：只看到右上角胶囊/面板，用它输入文字、点“开始聆听”或按 F9；
  - 切到其他应用（或最小化 DSH）：只看到左上角全局悬浮条，可点击说话；
  - 永远不会同时显示两个输入入口。F9/F10 全局热键、语音、TTS、确认/拒绝、设置不受影响（隐藏的窗口句柄仍在，热键仍注册在它上面）。
- 验证：`IsDshWindow(DSH hwnd 265194)=True`、`IsDshWindow(Edge hwnd 1379994)=False`；重载后 `skydive_flow_diag` 显示 F9/F10 已注册、sidecar 运行中；未强行切换前台（避免打扰用户正在用的 Edge），实际隐藏效果待用户切回 DSH 确认。

## 关闭/最小化左上角黑色悬浮条：`floatingBar` 开关（2026-12-29 晚，v0.2.5）

- 用户问“黑色悬浮条可否关掉或最小化”。新增布尔设置 `floatingBar`（默认 `true`）：
  - DSH 胶囊设置面板新增复选框「显示左上角黑色悬浮条（切到其他应用时）」（`checkRow('floatingBar', ...)`）；
  - `skydive_flow_settings({"set":{"floatingBar":false}})` 也可以直接关；
  - Host 在 sidecar `hello` 与设置变更时发 `{cmd:'floating_bar', on: config.floatingBar !== false}`；`effectiveSettings` 含 `floatingBar`（缺省 true）。
- sidecar：`OverlayForm` 增加 `floatingBarEnabled`（默认 true）与 `SetFloatingBar(bool)`；`SyncOverlayVisibility()` 改为 `shouldShow = floatingBarEnabled && !Actions.IsDshWindow(GetForegroundWindow())`。关掉后任何应用上都不显示黑条（相当于最小化到后台）；sidecar、窗口句柄、F9/F10 热键、麦克风、TTS、OverlayCanvas 标注与 DSH 胶囊全部照常。重新打开设置 true 后，若当前不在 DSH，400ms 内恢复显示。
- 验证（前台为 Edge，避免打断用户）：
  - `floatingBar=true` → Win32 `IsWindowVisible(overlay)=True`；
  - 设为 `false` → 0.9s 内 `visible=False`；
  - 再设回 `true` → `visible=True`；
  - 最后为用户设为 `false`：当前悬浮条已隐藏；`skydive_flow_diag` 热键 F9/F10 已注册、sidecar 运行中。
- 单测 39 项（Client 设置面板 5→6 个复选框；新增 `floatingBar=false` RPC 断言，未新增测试数）。
- 未做：系统托盘图标/右键关闭（如果以后想要“最小化到托盘”，可再加）。
