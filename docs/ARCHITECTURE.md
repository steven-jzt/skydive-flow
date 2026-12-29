# Skydive Flow · 架构与协议（路线 A）

> 目标：在 Windows 上复刻 Skydive 风格体验——**持续听、持续看、话没说完就动手、随时能打断/纠偏**。
> 形态：**DSH 插件（Host + Client）+ 原生悬浮窗 sidecar**。
> 状态：v0.1 原型设计，实现见 `plugin/`。

## 1. 为什么是路线 A

| 需要的能力 | 复用 DSH | 自己实现 |
|---|---|---|
| 模型路由、登录、计费 | `ctx.llm.stream` / 默认模型选择 | — |
| 语音识别 | `ctx.speechToText`（本地 SenseVoice / 云端 ASR） | 采集、VAD、句段切分、双工调度 |
| 语音合成 | `ctx.textToSpeech`（可选） | 播报队列、打断 |
| UI 外壳 / 主题 / 会话 | DSH Web Client slot `shell.overlay` | 浮窗组件、状态展示 |
| 全局热键、跨应用置顶悬浮窗、后台收音 | — | 原生 sidecar（C# WinForms，系统自带 csc 编译） |
| 屏幕帧、键鼠执行 | — | 原生 sidecar（GDI 抓屏 + SendInput） |
| 全双工编排、双脑、流式动作、打断、确认 | — | Host 侧实时引擎 `engine.js` |

纯插件做不到“在任意应用上方常驻、全局热键、后台收音”；纯独立 App 要重造登录/模型/ASR/TTS。路线 A 取中间：**DSH 提供大脑与账户，原生小窗提供身体与存在感**。

## 2. 组件

```
┌──────────────────────────── Windows 桌面 ─────────────────────────────┐
│ SkydiveOverlay.exe（sidecar，WinForms + winmm + GDI + SendInput）     │
│   • 置顶胶囊浮窗（状态 / 字幕 / 点击开始或停止）                       │
│   • 全局热键：按住 Ctrl+Alt+F9 说话；Ctrl+Alt+F10 急停                  │
│   • 麦克风采集（16kHz PCM16）→ 能量 VAD → 端点切句 → 发送 WAV          │
│   • 抓屏（JPEG）按需返回；执行 click/move/type/key/scroll              │
│   • stdin/stdout NDJSON 协议                                           │
└───────────────▲──────────────────────────────────────┬────────────────┘
                │ 事件：hello/audio/frame/result/hotkey │ 命令：listen/capture_frame/action/ui/quit
┌───────────────┴──────────────────────────────────────▼────────────────┐
│ DSH Host 插件（Node/Cordis）                                           │
│   • FullDuplexEngine（状态机、流式动作 DSL、打断、确认、急停）          │
│   • Fast Decider：ctx.llm.stream(reasoningEffort:'off') 流式文本       │
│   • Planner/Reflector：按需 low-think 自审（里程碑 3）                  │
│   • ASR：ctx.speechToText.transcribe；TTS：ctx.textToSpeech（可选）      │
│   • RPC 通道 '/skydive-flow'（status/start/stop/submit/confirm）        │
└───────────────▲──────────────────────────────────────┬────────────────┘
                │ RPC                                    │
┌───────────────┴──────────────────────────────────────▼────────────────┐
│ DSH Web Client 插件                                                    │
│   • shell.overlay 内的状态胶囊（状态、转录、回复、动作日志、停止/确认）  │
└───────────────────────────────────────────────────────────────────────┘
```

降级策略：sidecar 不存在时插件照常加载，只保留窗口内胶囊与文本指令（动作会报“桌面伴侣未连接”）；ASR 不可用时仍可文本输入；TTS 不可用时不朗读。

## 3. 全双工数据流

```
mic ──20~100ms PCM──▶ sidecar VAD ──(句段 WAV)──▶ Host ASR ──final text──▶ Engine
                                                                              │
                                                          ┌───────────────────┤
                                                          ▼                   ▼
                                                   Fast Decider 流        Frame Provider
                                                  (thinking OFF)        (按需抓屏)
                                                          │ token 增量
                                                          ▼
                                               StreamingActionParser（行协议）
                                                          │ 完整一行立即执行
                                                          ▼
                                                    sidecar 执行键鼠
```

关键点：
1. **说话与执行不互斥**：收音线程永远在跑；执行动作期间继续收音频。
2. **未说完就动手**：ASR 产出稳定 partial 后 Engine 可提前提交给 Fast Decider；新 partial 显著变化则 `steer`。
3. **打断/转向**：执行中出现有效新语音 → 取消当前 decider stream 与未执行动作 → 带“已完成步骤 + 新要求”重新决策。已完成动作不回滚。
4. **动作级流式**：Fast Decider 每输出一个完整行就执行，不等整段回复。行协议见 §4。
5. **急停**：全局热键 / 浮窗点击 / Client 按钮 → `engine.stop()` → abort 一切、清空队列、sidecar 停止注入。
6. **过期帧防护**：sidecar 返回宽度/高度与时间戳；Engine 在带坐标动作前校验帧新鲜度（`frameMaxAgeMs`），过期则重新抓帧（里程碑 3）。

## 4. 流式动作 DSL（行协议）

Fast Decider 只输出“一行一条动作”，Engine 遇 `\n` 即解析执行；空行与不认识的命令行忽略。

| 行 | 含义 |
|---|---|
| `click x y` | 左键单击归一化到 0..1000 坐标（推荐，抗分辨率变化） |
| `click right x y` / `click double x y` | 右键 / 双击 |
| `move x y` | 移动鼠标 |
| `type 文本` | 键入文本 |
| `key ctrl+c` | 组合键（ctrl/alt/shift/win + 键） |
| `scroll dx dy` | 滚动（px 格） |
| `wait 500` | 等待毫秒（上限 10s） |
| `say 文本` | 回复/播报，不执行动作 |
| `confirm 文本` | 停在高危确认，等待 `approve`/`deny` |
| `done [文本]` | 任务结束 |

坐标约定：模型看到画面元数据 `frame w h`，输出 0..1000 归一化坐标；sidecar 按真实屏幕像素换算。

系统提示词（Host 拼装）：
- 你是实时桌面操作员，只输出 DSL 行，不要解释、不要 markdown。
- 先用 `say` 简短回应（可选），需要看屏时先 `done`？不：先 `wait`？——见里程碑 3 的两段式：当缺少画面时以 `see` 请求新帧后再决策。
- 高危动作先 `confirm`；结束时 `done`。

## 5. Host 引擎接口（`plugin/engine.js`）

```js
new SkydiveFlow({
  decide,        // async ({ text, frame, history }, { signal }) => string | AsyncIterable<string>
  actuator,      // { execute(action, { signal }) }
  frameProvider, // optional () => Promise<{ jpeg, width, height, ts }>
  config,
})
  .submitText(text)   // 新任务或转向
  .pushPartial(text)  // ASR 部分结果（稳定后提前执行）
  .pushFinal(text)    // ASR 最终结果
  .steer(text)        // 强制接手/纠偏
  .stop()             // 急停
  .approve(bool)      // 回答 confirm
  .snapshot()         // { state, goal, reply, actions, pendingConfirm, error, ... }
  .on(fn)             // 事件流：state/transcript/partial/action/reply/done/confirm/stopped/error
```

`state`：`idle | deciding | acting | confirming`。

## 6. Sidecar NDJSON 协议（stdin / stdout，UTF-8 一行一个 JSON）

Host → sidecar：
- `{"cmd":"listen","on":true}` 开始/停止麦克风
- `{"cmd":"capture_frame","id":"f1"}` 抓一帧 → `{"type":"frame","id":"f1","jpeg":"<b64>","w":2560,"h":1600,"ts":...}`
- `{"cmd":"action","id":"a1","action":{"kind":"click","x":500,"y":500}}` → `{"type":"result","id":"a1","ok":true}`
- `{"cmd":"ui","state":"idle","text":"...","reply":"..."}` 更新浮窗显示
- `{"cmd":"quit"}` 退出

sidecar → Host：
- `{"type":"hello","version":"0.1.0","screen":{"w":2560,"h":1600}}`
- `{"type":"audio","wav":"<b64>","ms":1234}`（VAD 切好的一整句）
- `{"type":"hotkey","name":"talk_down|talk_up|stop"}`
- `{"type":"frame",...}` / `{"type":"result",...}` / `{"type":"error","message":"..."}` / `{"type":"log","message":"..."}`

## 7. 里程碑

- **M1（本轮）**：架构文档 + 纯引擎（流式 DSL、打断、确认、急停）+ 单测；DSH 插件骨架（RPC + 窗口内胶囊）。
- **M2**：原生 sidecar（浮窗 + 全局热键 + 麦克风 VAD + 抓屏 + SendInput）与 Host 联调，语音→动作→急停最小闭环。
- **M3**：双脑（planner/low-think 自审）、帧持续流与过期校验、视觉/给模型看图、TTS 播报、partial 提前执行 + 软打断调优、确认 UI、设置/持久化。
- **M4**：产品化（热键配置、错误恢复、测试、文档、图标/详情页、可选发布）。

## 8. 风险与约束

- DSH 0.4.0-rc.1 内部 API 仍在变（我们已见过路由热重载残留、CLI 路径写死）；插件对外只依赖公开服务与自有 RPC，sidecar 与 DSH 解耦。
- 浏览器/Electron 渲染器无法提供跨应用置顶、全局热键、后台麦克风；这些必须走原生 sidecar。
- 实时语音识别：官方 `speechToText` 是整段转写（final），M2 先用 VAD 句段 + final；真正的 partial ASR 需在 M3 接入流式识别或本地增量识别。
- 安全：坐标动作默认只可点击/键入，不执行 shell；`confirm` 必须经过用户；急停随时可用。密码框/敏感字段保护在 M3。
- 依赖模型遵守 DSL：用短 system prompt + 两段式（先看屏再动作）降低幻觉；对非法输出忽略并记录。

## 9. 实现记录（2026-12-28）

- 已完成 M1 与 M2 的大部分：Host 引擎 9 项单测通过；DSH 插件安装成功并 active；Client 胶囊可见；
  sidecar 可编译/启动/抓屏/移动鼠标/注册热键；`skydive_flow_run` 实测驱动模型流式输出并让鼠标落到目标坐标。
- 坐标：sidecar 以 2560×1600 物理像素虚拟屏幕为基准，模型用 0..1000 归一化；`MoveAbsolute` 用
  `SendInput(MOUSEEVENTF_MOVE|ABSOLUTE|VIRTUALDESK)` 实现（不依赖 `SetCursorPos`）。
- 运行目录：sidecar 部署在 `~/.dsh-skydive-flow/bin/SkydiveOverlay.exe`，避免直接从 DSH 工作区运行 exe
  时 `SetCursorPos` 返回 `ERROR_INVALID_HANDLE` 的环境限制（`SendInput` 路径已不受影响，但仍保留部署目录）。
- 语音链路实测（合成语音）：`skydive_flow_voice` → sidecar `feed_wav`（与麦克风相同的 VAD 状态机，
  6.9s 句段）→ `audio` → DSH `speechToText`（语言跟随 `snapshot().selection.language`）→ 引擎 →
  `move(500,500)` → 光标 `(1280,800)`。修复了语言硬编码 `zh-CN` 被 provider 拒绝的问题。
- 实时急停实测：`wait 9000` 执行中 `skydive_flow_stop`，9.5s 后仍 idle、无后续回复。
- 实时转向实测：`wait 9000` 执行中再提交，目标合并「原目标 + 用户补充/纠正」，立即切到新决策并回复「已转向」。
- 新增 Host 工具：`skydive_flow_status`、`skydive_flow_voice`；新增 sidecar 开发命令 `feed_wav`。
- 尚未完成：真实物理麦克风/热键人工实测、`hello` 之后的持续帧流（定时抓屏）、给模型看截图（需要
  attachments/视觉模型）、partial 流式 ASR、双脑 planner/reflector、TTS 队列、confirm 的浮窗按钮
  （目前经 DSH 胶囊确认）。

## 10. M3 第一阶段记录（2026-12-28 晚）

- **视觉输入已实现并实测**：`decide` 检查 `ctx.llm.resolveModelInfo().inputModalities` 是否含 `image`（默认
  `deepseek-official / deepseek-flash` 支持）；用 `ctx.attachments.saveImage({ data, mediaType:'image/jpeg' })`
  入库，把 `{ type:'image', attachment }` 与文字内容块一起交给 `ctx.llm.stream()`。支持 config
  `visionModel` / `visionProvider`；模型不支持图片时只发文本并记录日志。
  - 实测「看屏幕说标题」→ 回答「这是你的净值曲线。」与 sidecar 抓帧一致。
  - 实测视觉定位 → `move(197,111)` → 光标落在 `(504,178)`（浮窗中心）。
- **原生确认按钮**：浮窗在 `confirming` 状态增高，绘制提示文案与「允许/拒绝」按钮；点击后分别发送
  `{"type":"hotkey","name":"confirm","approve":true/false}` → Host `engine.approve()`。
  实测：浮窗显示确认界面 → 点击「允许」→ 任务继续并回复「按钮确认通过」。
- **语音控制层**（Host `transcribeAndSubmit` 内，转写后、进引擎前）：
  - `confirming` 时整句为确认词（确认授权/确认/允许/同意/…）→ approve(true)；拒绝词（拒绝/不允许/不同意/取消/…）→ approve(false)；
    其他语音在确认期间被忽略（避免误取消）。
  - 任意时刻整句为停止词（停止/停下/停/急停/取消任务/中断/stop 等）→ `engine.stop('voice')`。
  - 实测：WAV「确认授权。」放行；WAV「停止。」中止 `wait 9000`。
- 新增 Host 工具：`skydive_flow_confirm`、`skydive_flow_models`。
- 下一步：每步动作前重新抓帧/持续帧流、partial 流式 ASR（边说边做）、TTS 播报、planner/reflector 双脑、
  真实物理麦克风与人工热键验收。

## 11. M3 第二阶段记录：流式 partial ASR + 持续帧流（2026-12-28 晚）

- sidecar `MicCapture`：说话中每 ~600ms 发 `audio_partial` 快照（≥450ms 开始），单线程顺序发送队列保证
  同一 utt 的 ms 严格递增；final `audio` 带同一 `utt`。`feed_wav` 支持 `realtime:true`（100ms/帧回放）。
- Host：`audio_partial` → 最新优先单在飞转写队列 → `engine.pushPartial`；final 后丢弃 `utt <= lastFinalUtt`
  的 partial 结果。默认 `partialCommitMinIntervalMs:900`、`earlyMinChars:12`、`earlyActionPattern` 动作词过滤。
- 引擎：增长 partial 不重启（`partial_extend`），分叉/修正才 abort 重跑；early run 完成后 5 秒内兼容的
  final 直接采纳（`final_adopt`），避免重复动作。单测 11 项全过。
- sidecar `stream_frames`：执行期间按 fps 1~2 定时抓屏发无 id `frame`；Host 在 deciding/acting 自动开启，
  idle/confirming 关闭；`frameProvider` 复用 ≤1.5s 的流帧，否则按需抓取；status 暴露缓存帧数。
- 实测：sidecar 静态回放 11 个 partial（500→6500ms，有序）+ final 6900ms；frame stream 约 1fps/2560×1600；
  realtime 两句话回放中，B 句 partial_commit 40.359 → action 41.98（move(998,500)+reply 右边到了）→
  final 45.840 → final_adopt（无重复）；帧流在 status 中可见（3~16 帧缓存）。
- 仍然存在：`earlyMinChars:12` + 动作词门槛可能让较短命令不做提前执行（等 final 即可），可按需配置；
  TTS、双脑 planner/reflector、真实麦克风/热键人工验收未做。

## 12. M3 第三阶段记录：本地 TTS 播报（2026-12-28 晚）

- sidecar 新增 `TtsSpeaker`：使用 `System.Speech.Synthesis.SpeechSynthesizer`（csc 引用
  `Framework64\v4.0.30319\WPF\System.Speech.dll`），优先选中文语音/环境变量 `SKYDIVE_TTS_VOICE`，默认音频设备输出；
  `Speak()` 先 `SpeakAsyncCancelAll()` 再 `SpeakAsync()`；`SpeakStarted/SpeakCompleted` 通过 NDJSON
  `{"type":"tts","state":"started|done"}` 回报；提供 `--tts-selftest`（合成 WAV 不播放）。
- sidecar 命令：`{"cmd":"speak","text":...}`、`{"cmd":"speak_stop"}`；`MicCapture.TtsMuted` 在播报期间抑制
  连续聆听的 VAD（`hold/injecting` 除外），150ms 定时器同步状态；F9/F10 与 speak/stop 都触发 `tts.Stop()`。
- Host：引擎 `reply`/`confirm` → `speak`；`final`/`stopped`/工具与 UI 急停/语音停止 → `speak_stop`；
  sidecar `tts` 消息记为事件；`config.tts:false` 可关闭。
- 实测：`--tts-selftest` → `tts-selftest ok bytes=143966 voice=Microsoft Huihui Desktop`；
  实际 say → `tts started` 15:04:38.070 → `tts done` 15:04:40.623；长句 + 工具急停 → `tts started` 15:04:55.613 →
  `tts done` 15:04:57.644（约 2.03 秒，朗读被打断）。
- 尚未做：TTS 队列（当前新播报覆盖旧播报）、标题/进度式流式 TTS、双脑 planner/reflector、真实麦克风/热键人工验收。

## 13. M3 第四阶段记录：完成自审 reflector（2026-12-28 晚）

- 引擎：`new SkydiveFlow({ reflect })` 可选钩子；仅非 early、actions>0 的正式任务在 `done` 后执行一次。
  先重新调用 frameProvider 拿动作后的新帧（`frame(reflect:true)`），再调用 `reflect(ctx,{signal})`；
  事件 `reflect_start` / `reflect`（文本）/ `reflect_fix`（修正动作数）。通过判定兼容
  `OK|done|通过|完成|已确认|无需修正|不用修正`；否则解析为 DSL 执行（最多 3 条、遇 done 止），不再递归自审。
  `config.maxReflections` 默认 1；`config.reflect:false` 关闭。
- Host：`reflectRun` 复用 `ctx.llm.stream`，`reasoningEffort: 'low'`，vision 模型附带新截图（attachments.saveImage，
  name `skydive-reflect.jpg`），system prompt 要求通过只输出 OK。单测 13 项全过（含：自审使用新帧、自审修正 DSL 被执行、
  OK 不追加动作、early run 不自审）。
- 实测：左上角移动 → reflect 返回 done（兼容为通过）；中央移动 → reflect OK，自审耗时约 2.85s；
  期间 TTS 已播报回复。

## 14. 真机麦克风/热键排查记录（2026-12-28 深夜）

- 用户反馈“按键说话没反应”。事件流显示只有两次 `hotkey click_toggle`（15:10:57.680 开 / 15:10:59.790 关），
  没有 `talk_down`，窗口内也没有 audio/partial/transcript；`skydive_flow_diag` 显示 F9/F10 热键注册成功。
- 修复 1：sidecar `MicCapture.OnWave` 的 `WIM_DATA` 比较值 `0x3C2` → `0x3C0`。
- 修复 2：重挂缓冲不再清零 `dwFlags`（保留 `WHDR_PREPARED`），直接 `waveInAddBuffer` 并报错误码；记录 `waveInStart` 结果。
- 修复 3：`StopContinuous()` 先 `FinishLocked()` 提交进行中的句段再关麦；F9 轻点（<350ms）= 持续聆听切换，
  按住（≥350ms）= 松开提交的 push-to-talk；状态文案同步；新增 `skydive_flow_listen`、`skydive_flow_diag` 工具与
  sidecar `diag` 命令、`sidecar_log` 事件。
- 修复后实测：frames 正常增长（67→249，约 100ms/帧），但 `rmsPeak/rmsLast` 恒为 0。独立最小 waveIn 测试
  （16k mono、48k stereo，同步外放合成语音）同样 peak≈0.0000–0.0001；Windows 隐私 ConsentStore microphone
  （HKCU/HKLM/NonPackaged）均 Allow；`waveInGetNumDevs()=1`，唯一设备为 Intel 麦克风阵列。
  → 代码采集链路已通，当前系统麦克风输入为数字静音，需检查硬件静音键/隐私遮挡/输入设备与音量。
- 后续用户实测（15:23:27）：物理麦克风已能工作（8 个 partial、RMS 峰值 0.0544、3 个句段）。快速模型
  `click(890,20)` 未命中最小化按钮；自审耗时 7.76s 且返回 `click x=1482 y=19 button=left count=1 done`
  被解析器忽略。修复：`reflectTimeoutMs=4000` 自审超时跳过；新增 `reflecting` 状态（自审中…）；
  `parseXY` 限定 0..1000；容忍 click 的 key=value 形式；强化 fast/reflector 提示词。单测 14 项。
- 用户反馈“回复笨、慢”：模型把“完全不像。”这类评价当任务，去点输入框/Ctrl+A/type 自己的解释；
  每步 reflect 又加 2.6–4s。调优：默认 `reflect` 关闭（`config.reflect:true` 才启用，超时 4s 保留）；
  SYSTEM_PROMPT 区分对话/指令、禁止擅自输入、短回复、不自述过程。实测“完全不像。”→ 仅文本回复 0 动作；
  中央移动任务 done 后立即 idle（无 reflect 延迟）。

## 15. 夜间推进 1：多步视觉闭环（look）

- DSL：`look [note]`（`see`/`again` 别名）——本批动作结束后请求看新画面继续；`done` 才表示任务完成。
- `engine._executeRun` 外层按 `maxVisualSteps` 循环（host 默认 4，early 固定 1 轮）：每轮 capture 新帧（round>1 → `frame {round}`）
  → `decide({text, frame, history, round, actions, note})` → 按行执行；遇 `look` 且还有额度则 `observe {round, note}` 并进入下一轮，
  无额度或 early 时发 `observe_limit` 结束；`done` 由 `_runAction` 发出且不重复。完成自审仍在全部轮次后（如启用）。
- Host：decide 提示词注入 round/已执行动作/上一轮备注；系统提示词说明 look/done 语义与“每轮 1~3 动作后 look”。
- 测试：引擎单测 16 项全过（含 look 新帧循环与上限）。夜间未做真实桌面/声音实测。

## 16. 夜间推进 2：打断（barge-in）

- sidecar：F9/单击在 `tts.Speaking` 时 → `tts.Stop()` 并确保/保持 continuous 聆听（发 `click_toggle on`），
  不误关麦克风；否则维持原 toggle/hold 逻辑。
- Host partial 转写层新增短口令：停止词 → `engine.stop('voice')` + `speak_stop`；确认中允许/拒绝词 →
  `engine.approve(true/false)`（partial 阶段即生效，不等 final）。

## 17. 夜间推进 3：用户接管（pause / resume）

- sidecar `OverlayForm.takeoverTimer`（150ms）：`uiState=="acting"` 且非 takeoverSent 时，若合成输入基线后 ≥500ms，
  检测光标累计位移 >18px 或 `GetLastInputInfo` 显示最近 400ms 有晚于合成输入 >120ms 的用户输入 →
  发 `hotkey takeover`。`NoteSyntheticAction()` 在每个动作（成功/失败）后更新基线。
- 引擎 `pause(reason)`：`_runGen++`、abort、settle confirm、保存 paused 快照、状态 `paused`、发 `paused` 事件；
  `resume()` → `_start(goal + 接管/已完成动作说明, {early:false})`；`stop()`/`_start` 清空 `_paused`；snapshot 带 `paused`。
- Host：takeover → `engine.pause('takeover')`；`paused` → `sendUi({state:'paused'})` + `speak_stop`；
  语音“继续/恢复/继续任务/接着做/resume” → resume；新增工具 `skydive_flow_resume`；client/overlay 文案 `已暂停 · 用户接管`。
- 单测 17 项全过；夜间未做真机接管测试。

## 18. 夜间推进 4：安全门禁与设置持久化

- sidecar `Actions.Execute`：`type`/`key` 前 UIA `AutomationElement.FocusedElement.Current.IsPassword` 为真 → 抛出异常拒绝执行
  （错误回执“检测到焦点在密码/敏感输入框，已阻止键盘输入”）；UIA 引用加入 build-native.ps1。
- `skydive_flow_settings` 工具 + `~/.dsh-skydive-flow/config.json`：启动加载（DSH config 显式键优先），运行时更新
  白名单键并同步 engine.config / `engine._reflectFn`，可关闭 TTS、partial ASR、自审 reflect，调 maxVisualSteps、
  earlyMinChars、earlyActionPattern、visionModel 等；不传 set 返回当前设置。

## 19. 设置面板（DSH 胶囊）

- Client `FlowPill`：展开卡片底部 `<details>`「设置」——4 个开关（tts / partialAsr / safetyGate / reflect）+
  2 个步进器（maxVisualSteps 1..8、earlyMinChars 4..30，边界禁用）；每次改动调用 RPC `set-settings`。
- Host：`snapshot().settings = effectiveSettings()`；RPC `settings` / `set-settings`；`skydive_flow_settings` 工具复用
  `persistSettings/effectiveSettings`；数值夹取（maxVisualSteps 1..8、earlyMinChars 4..30），布尔容忍 `"false"`/`0`/`""`。
- 测试：`plugin/test/client.test.mjs` 5 项（极简 React 渲染器执行 FlowPill：结构、4 开关 2 步进器、RPC 负载、边界、旧 Host 兼容）。

## 20. 本地高危操作门禁（UIA probe + 输入后回车兜底）

- sidecar `Actions.Probe(nx, ny, focus)` + `cmd:"probe"`：UIA FromPoint/FocusedElement → `{name, controlType, className}`；
  无名时向上 3 层找名称；只读不移动鼠标。Host 诊断工具 `skydive_flow_probe`。
- engine：`assessRisk/looksLikeMessageInput/RISK_WORDS`；构造参数 `guard`；动作执行前调用 guard，
  `{risky:true}` → `confirming` + `_waitConfirm` → 允许则动作加 `safetyApproved:true` 并发 `safety_approved`；拒绝 → 回复「已取消」+
  `done(cancelled)` 结束运行；guard 异常/超时放行并记日志；Promise.race 让 stop/pause 立即生效。单测 21 项。
- Host `safetyGuard`（受 `safetyGate` 开关控制，默认开）：click → probe(x,y) 名称匹配风险词；单键 enter/return/space →
  probe(focus) 名称匹配风险词或“像聊天输入框”；额外兜底：前一个动作是带非空文字的 `type` 且当前是回车 → 强制确认
  （覆盖 Chromium/Electron 网页内容 UIA 只能读到文档级节点的情况）。探测失败不阻塞。
- 实测：`skydive_flow_probe` focus=true 读到 DSH 窗口 Document 名称；坐标探测在 Electron 窗口返回 Chrome Legacy Window /
  Group 级节点（有限），确认了需要“输入后回车”兜底。

## 21. 速度优化（2026-12-29）

- 调研公开插件 `dsh-skydive-win@3.6.1`（npm 源码）：本地即时通道 `instant.mjs`、常驻原生进程 `fast-desktop`、常驻 agent-desktop MCP、
  warm/prewarm 子进程、intent 前置分类、SenseVoice 本地流式 + 云端校正；详见 `docs/SPEED.md`。
- engine：`buildInstantPlan`（window/显示桌面/move 锚点/寒暄）、`extractAppLaunchQuery`、`pickAppShortcut`、`window`/`launch` DSL、
  构造参数 `instantHint`（即时指令跳过抓帧）；单测 25 项（总 30）。
- sidecar：`window`（Win32 ShowWindow）、`launch`（.lnk 或 System32 白名单 exe）；`SilenceMs=450`、`PartialEveryMs=400`、`PartialMinMs=300`。
- Host：应用索引（开始菜单/桌面 .lnk + 内置系统工具；异步预热 + 5 分钟 TTL 的 SWR）、`canSeeModel` 60 秒缓存、
  `metric` 事件（prepare/ttft/instant/act）、snapshot.latency 与 status 时延行；默认 partialStableMs 300、partialCommitMinIntervalMs 700、earlyMinChars 10。
- 实测（本机单次）：即时指令 0ms 首 token、完成 121–251ms；模型聊天/截图 1.3–1.4s 首 token；详见 `docs/SPEED.md`。

## 22. 确认态与“第二句话”延迟修复（2026-12-29 凌晨，v0.1.2）

- engine：`classifyConfirmReply(text)` → `'allow' | 'deny' | 'other'`（扩充允许/拒绝口语词）。
- Host：`confirming` 状态下 final 若为 `other`（新指令/更正）→ `engine.stop('superseded')` + `pushFinal(新文本)`（新目标，不与旧任务合并）；
  回答确认（overlay/ui/voice_partial/voice_final）后立即 `speak_stop`；确认提示 TTS 文本截断 ≤40 字并按需追加“请说允许或拒绝。”。
- 语音流水线：`audio` 整句到达时 abort 在途 partial 转写（`partialAbort`）并丢弃过期结果；新增 `audio` /
  `transcript.tookMs` / `asr_empty.tookMs` / `partial.tookMs` / `confirm_answer` / `confirm_superseded` 事件，便于区分 ASR 慢、
  确认态挂起与模型慢。单测 32 项（引擎 27 + Client 5）。
- 实测回声：TTS 播报 2–3 秒期间（mic 开启、连续聆听）`rmsPeak=0.0272`、78 帧中 1 帧过阈值（0.022）→ 回声较低；声学 barge-in 仍留待后续。

## 23. 停止口令、控制语音消费与识别兜底（2026-12-29 凌晨，v0.1.3）

- engine：`isStopCommand(text)`（容忍“停止，停。/停一下/停下来吧/别动了/不要继续了”；“停止播放音乐/停车”不算）。
- Host 语音控制层：
  - `consumedControlUtt`：partial 阶段已消费的控制口令（停止 / 确认允许拒绝 / 暂停后继续）→ 同 utt 的 final 直接 `final_ignored`，不再送模型。
  - 语音停止 `voiceStop()`：`engine.stop('voice')` + `speak_stop` + `listen off` + `listenOn=false` + UI idle；下次点黑窗/F9 重新开始聆听。
    F10 / UI 急停行为不变。
  - final 为空且 `audioMs>=400` → 等 150ms 重试一次；仍空且同句 partial（15 秒内）→ `asr_partial_fallback` 兜底；事件带 `tookMs`/`retried`。
  - 可选 `asrProvider` / `language` 设置：`resolve({providerId, language})` 首选 provider，失败回退 DSH 默认（60 秒冷却），语言不被接受时降级 `auto`；
    `speechLanguage` 在选本地 SenseVoice 且 DSH 语言为 auto 时给 `zh`。
  - `skydive_flow_diag` 增补 DSH STT selection 与各 provider 语言列表（实测：deepseek-asr(auto) 约 0.5–0.7s；sensevoice-local(auto,zh,en,yue,ja,ko) 约 3s）。
- sidecar：`SilenceMs=600`、`MinSpeechMs=250`（450/200 → 减少半句与空识别）；partial 间隔/首个门槛保持 400/300ms。
- 实测：真实语速注入“停止，停。”→ `voice_stop` + 聆听关闭、无模型调用；`listen on` 恢复 listening。
- 单测 33 项（引擎 28 + Client 5）。

## 24. 夜间推进（2026-12-29 凌晨，v0.2.0）：声学 barge-in + 屏幕叠加指导层

- **barge-in**：`MicCapture` 在 `TtsMuted` 静音期间仍对帧算 RMS；`BargeDetector`（Threshold 0.055、NeedMs 200、回落 1.5× 衰减）累计超门槛 → `BargeRequested`；
  `OverlayForm.ttsTimer`（150ms）→ `tts.Stop()` → 确保/保持 `StartContinuous` → 发 `hotkey barge_in`（Host 记日志）。检测期音频丢弃不转录；
  停播后进入正常 VAD。设置 `bargeIn`（默认 true）经 `{"cmd":"barge_in","on":bool}` 下发；hello 与设置变更时同步；diag 含 `bargeIn/bargeRequested`；Client 新增开关。
  反射单测覆盖回声/抢话/尖峰/衰减；真实扬声器与真人语音待验。
- **overlay**：engine `parseActionLine` 新增 `point/circle/arrow/label/clear`（0..1000；label 需文字；arrow 需 4 坐标）→ `{kind:'overlay', op, x, y, [x2,y2], [text]}`；
  `_runAction` 对 overlay **跳过 safety guard**；System Prompt 增补命令与指导模式规则。
  sidecar `OverlayCanvas`（全屏 TopMost + WS_EX_TRANSPARENT/NOACTIVATE/TOOLWINDOW；TransparencyKey 品红；红圈白描边/红点/箭头/深色气泡/椭圆；最多 30 个）；
  `HandleCommand action`：kind=overlay → `form.ApplyOverlay(action)` 不注入键鼠；其它状态类动作前 `ClearOverlay()`；`clear` / F10 / 语音停止 / 胶囊急停 / host `overlay_clear` 清空。
  `--overlay-selftest` 离屏渲染 PNG（不建窗口）；真实模型标注实屏截图核对后由 `clear` 清除。
- 单测 35 项（引擎 30 + Client 5）。

## 25. 夜间推进续（v0.2.1）：标注抓屏隔离、可选唤醒词、调研笔记

- `OverlayCanvas.OnHandleCreated` → `SetWindowDisplayAffinity(Handle, 0x11 /* WDA_EXCLUDEFROMCAPTURE */)`；CopyFromScreen 实测标注不进截图（侧车抓屏同为 GDI）。
- engine `stripWakeWord(text, wakeWord)`；Host 在 partial / final（普通新指令 & 确认态取代新指令）走唤醒词门控，不匹配 → `wake_ignored`；
  停止（`isStopCommand`）、确认允许/拒绝（`classifyConfirmReply`）、暂停后“继续”分支在门控之前处理，不受唤醒词限制；`wakeWord` 设置留空=关闭。
- 新工具 `skydive_flow_overlay`（点/圈/箭头/标签/清除，直接请求 sidecar action，绕过模型）。
- `docs/research/skydive-genuine-notes.md`：子代理产出（241 行；官方/第三方来源 + 未核实项 + 8 条建议）。关键提醒：正版默认不语音播报；
  官方无 ms/帧率/token 数据；系统卡两级安全检查与红队复现；Acoustic Cascade 外部语音注入（未同行评审）；标注应抓屏隔离。
- 单测 36 项（引擎 31 + Client 5）。

## 26. 借鉴 DSH 内置 CUA（v0.2.2）：受保护应用拦截

- 调研笔记 `docs/research/dsh-cua-notes.md`（官方 api-docs / guide computer-use-mcp / 本机 `dsh-cua-windows` README / cordis_inspect 服务目录）。
- sidecar `Actions.BlockedByProtectedApp(kind, a)` + `IsProtectedProcess` / `SetProtectedApps`：
  BuiltinProtectedApps（keepass, keepassxc, 1password, bitwarden, lastpass, dashlane, keeper, enpass, roboform, logonui, consent, credentialuibroker, lockapp）
  + 设置 extra；type/key → 前台窗口进程；click → NormX/NormY 目标点的 `WindowFromPoint` 进程；scroll → 光标下窗口进程；其它动作不拦。
  命中 → 抛异常（动作失败）；`Win32` 增 `GetWindowThreadProcessId`、`WindowFromPoint`。
- Host：设置 `protectedApps`（字符串）追加名单，hello 与 persistSettings 时发 `{"cmd":"protected_apps","apps":"..."}`；sidecar `HandleCommand` 调 `Actions.SetProtectedApps`。
- 反射单测见 plugin/README；JS 测试仍 36 项。

## 27. “最小化桌面”语义与只说不做校验（v0.2.3）

- engine `buildInstantPlan`：`最小化桌面 / 把桌面最小化 / 把桌面上的窗口最小化 / 最小化最上层窗口 / 把最上面的窗口最小化` → `window minimize`（仅前台窗口）；ASR 把“窗口”误识别成 `窗/创`（如“最小化这窗”）在明确“最小化这/当前…”时也走即时；`最小化的窗/创` 则按恢复上一个最小化窗口处理（见 §28）；
  `显示桌面 / 最小化所有窗口 / 收起全部窗口` 仍 `key win+d`；`winObj` 扩展支持 最上层/最上面/最前面/顶层/前台/活动/桌面上的/的，最大化与还原同理。
- engine 新导出 `looksLikeActionRequest(text)`（动作词且无“解释/怎么/教我/演示/在哪…”）与 `looksLikeCompletionClaim(text)`（“已最小化/打开了/完成了…”）；
  `done` 事件新增 `early` 标记（early run 不参与校验）。
- Host `enforceHonestCompletion(ev)`：动作请求 + 非 early + 本轮无有效动作（click/move/type/key/scroll/window/launch/drag）+ 回复声称完成：
  `claim_blocked` → 250ms 后 `engine.submitText(goal + '\\n[系统校验] …')` 纠偏重试一次；若重试轮（goal 含 `[系统校验]`）或无动作：
  改 `engine.reply` 为实话、`sendUi({reply,text})`、`speak` 覆盖播报、`claim_corrected`；`claim_retry` 事件记录重试。
- 系统提示词新增规则 13–16（禁止谎报、直接命令直接做、window minimize vs key win+d、win+shift+m 是恢复而非最小化、restore_last 的用法）。
- 测试 39 项（引擎 34 + Client 5）。事件日志证据：01:51 假回复段落无 action 事件。

## 28. 恢复“刚刚最小化的窗口”（v0.2.3）

- 用户反馈：最小化当前界面后再让“把刚刚最小化的界面打开”，第二步做不到。原 `window restore` 只还原当前前台窗口；`key win+shift+m` 会恢复所有最小化窗口。
- engine `buildInstantPlan`：在 `INSTANT_COMPOUND` 之前匹配恢复句（这些句子常含“打开/再/然后”），→ `window restore_last\nsay 已恢复刚刚最小化的窗口。\ndone`：
  - 带恢复动词：`把刚刚最小化的界面打开 / 打开刚才最小化的窗口 / 把刚才的窗口恢复 / 把刚刚最小化的那个窗口重新打开 / 把刚才最小化掉的窗口恢复` 等；
  - 省略动词的残句：`把刚刚最小化的窗口 / 刚刚最小化的界面 / 最小化的窗 / 最小化的创`（要求含“刚刚/刚才…”或“最小化的”，避免把“最小化这个窗口/最小化当前窗口”误判成恢复）；
  - 全部恢复：`恢复所有最小化窗口 / 把所有最小化的窗口都打开 / 打开全部最小化的窗口` → `key win+shift+m`。
- DSL `window` 新增 `op=restore_last`（`parseActionLine` 接受；系统提示词规则 16 要求模型对“刚刚最小化的窗口”用 `window restore_last`）。
- sidecar `Actions`：
  - `WinEventHook(EVENT_SYSTEM_MINIMIZESTART)` 在 `Main` 中安装（`WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS`），记录最近 16 个被最小化窗口句柄；`window minimize` 与 `key win+d` 也显式调用 `NoteMinimizedWindow`（Win+D 记按键前的前台窗口）。
  - `window restore_last`：取最近仍有效的句柄；无记录时若桌面上只有一个最小化窗口则用它；`ShowWindow(SW_RESTORE)` 后在 UI 线程用 `AttachThreadInput` + `BringWindowToTop` + `SetForegroundWindow`/`SetFocus` 激活，必要时 `SwitchToThisWindow` 兜底；日志 `window restore_last -> hwnd … fg=…`。
  - 测试（10:05）：`最小化当前窗口` → `window minimize -> hwnd 265194`；`把刚刚最小化的界面打开` → `window restore_last -> hwnd 265194 fg=265194`，恢复且回到前台。测试窗口另验证了 hook 跟踪手动最小化与恢复（iconic true → false）。
- 测试 39 项（引擎 34 + Client 5；新增 restore-last 组）。测试期间 TTS 临时关闭并已恢复。

## 29. 单一输入入口：避免左上角悬浮条与右上角 DSH 胶囊同时出现（v0.2.4）

- 背景：项目有两套 UI——sidecar 的 `OverlayForm`（全局置顶黑色悬浮条，点击/热键控制语音，显示状态/TTS/确认）与 DSH Web Client 的 `shell.overlay` 胶囊（右上角：文字输入/开始聆听/急停/确认/日志/设置）。同时在前台确实会显示两个“输入窗口”。
- sidecar `OverlayForm` 新增 `fgTimer`（400ms）：
  - `Actions.IsDshWindow(Win32.GetForegroundWindow())`：进程名等于 `DeepSeek Harness`，或前台窗口标题含 `DeepSeek Harness`（浏览器中打开的 DSH 页面）→ true；
  - true → `Hide()` 悬浮条（DSH 内只保留右上角胶囊）；false → `Show()` 悬浮条（其他应用/桌面）。
  - `OnShown` 也立即同步一次，避免启动时短暂双显；`OnFormClosed` 停止定时器。
  - 隐藏不影响 `RegisterHotKey`（热键注册在窗口句柄上）与消息循环；`Application.Run(form)` 只在窗口关闭时退出，不会因为 `Hide()` 结束。`OverlayCanvas` 标注层不受影响。
- 验证：反射调用 `IsDshWindow`：DSH 窗口（hwnd 265194）→ True，Edge 窗口（hwnd 1379994）→ False；重载后 F9/F10 注册正常、sidecar 运行中、状态 idle。实际隐藏需切回 DSH 触发（未强行改变用户前台窗口）。
- 未做：把右上角面板再折叠/精简为单一胶囊、或提供“在 DSH 也显示黑色悬浮条”的设置；如需要可后续加。

## 30. 关闭/最小化黑色悬浮条：`floatingBar`（v0.2.5）

- 设置：`SETTINGS_KEYS` 增加 `floatingBar`（默认 true）；`effectiveSettings()` 返回 `config.floatingBar !== false`；`persistSettings` 按布尔键解析，Host 在 sidecar `hello` 与设置变更时发 `{cmd:'floating_bar', on}`。
- Client：设置面板在 `bargeIn` 之后新增 `checkRow('floatingBar', '显示左上角黑色悬浮条（切到其他应用时）')`；改设置走现有 `/skydive-flow set-settings`。
- sidecar `OverlayForm`：`floatingBarEnabled` 默认 true；`SetFloatingBar(bool on)` 更新后立即 `SyncOverlayVisibility()`；`SyncOverlayVisibility`：`shouldShow = floatingBarEnabled && !Actions.IsDshWindow(Win32.GetForegroundWindow())`；`HandleCommand` 的 `floating_bar` 通过 `form.Invoke` 调用 `SetFloatingBar`。
- 效果：`floatingBar=false` 时黑条在任何前台应用上都不显示（最小化到后台）；F9/F10、语音、TTS、OverlayCanvas、DSH 胶囊不受影响。恢复 true 且不在 DSH 时 400ms 内重新显示。
- 验证：Edge 前台时切换 `floatingBar` true→false→true，`IsWindowVisible(overlay)` 依次为 True/False/True；最后设为 false 已隐藏。39 项 JS 单测通过（Client 复选框 6 个 + floatingBar RPC）。
