# 正版 OpenAI Skydive 调研笔记

> 调研时间：2026-12-29 凌晨（Asia/Shanghai）。调研方式：公开网页检索与抓取，**未上手正版**、未安装任何东西、未操作本机运行中的插件。
> 口径标记：**[官方]** = OpenAI 发布文 / Help Center / 系统卡 / 发布会；**[第三方]** = 媒体上手、单用户拆解、开源克隆、学术披露；**[本仓库]** = `skydive-flow` 代码/文档（截至 2026-12-29 00:55 的 v0.2.0 快照）；**[推断]** = 本笔记基于前两者的工程判断，不是事实。
> 核心结论先说：正版没有公开工程论文或架构白皮书；一手材料只有发布文、GPT‑6.1 Terra 系统卡 Skydive 附录（以安全评测为主）、Help Center 和 23 分钟发布会。**正版默认不语音播报**（回复用屏幕文字/圈画/标注），所以“它说话时被插话”在正版公开资料里基本不成立；正版处理的是“任务进行中用户开口改口/叫停”和“鼠标/键盘接管”。我们插件的 TTS 播报 + 声学 barge‑in 是正版没有的“自创题”。

## 0. 一页速览

- **[官方]** 2026-12-14 发布，首发 macOS（macOS 26+）；12-18 更新接入 Windows；仅 Pro 100/200/500（EEA、英国、瑞士除外）与 Business Premium 席位，另有节日促销给 Plus/Business Standard 每周最多 60 分钟（至 2027-01-02 10:00 PT）。模型是 **GPT‑6.1 Terra**，不是新模型（来源：[发布文](https://openai.com/index/meet-skydive/)、[Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)、[系统卡 10.1](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)）。
- **[官方]** 架构一句话：把“截图→发给模型→操作→等下一张截图”的回合制，换成**整个桌面的实时视频流 + 语音的音频 token 流**，与模型的思考**交错**送入同一个模型，边看边听边想边做（来源：[发布文](https://openai.com/index/meet-skydive/)、[发布会文字稿 5:40–6:00](https://www.usetranscribe.io/yt/suIHOhNhgao/skydive-chatgpt-tool)）。
- **[官方]** 速度：整体宣称 **>10×**；响应时间 **Default 17× / Fastest 26×**；OSWorld 2.1 整任务 **约 2 分钟 vs 约 11 分钟（>5×）**、准确率“相近”、人类中位 1.6 小时；官方**没有公布任何毫秒级延迟**、帧率、分辨率或准确率百分比（来源：[发布文](https://openai.com/index/meet-skydive/)、[dev.to 逐项核对](https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2)）。
- **[官方]** 安全：产品层在发消息/永久删除等动作前“请你审阅并暂停几秒”；系统层是**同步运行的两级实时检查**（快探针 → 被标记才升级到第二级推理系统），且发布文明确“用户输入优先于 agent 输入”（来源：[发布文](https://openai.com/index/meet-skydive/)、[系统卡 10.4](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)）。
- **[官方]** 接管：移动鼠标/打字可暂停，但**部分动作可能继续**，停手后**可能重新接管指针**；要彻底停用 Stop 按钮、侧栏 Stop Skydive、1 秒内双击 Esc（Mac）或再次按启动快捷键（来源：[Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)、[发布文](https://openai.com/index/meet-skydive/)）。
- **[第三方]** 上手口碑分化：Pro 500 + Fastest 演示“快得惊人”，Pro 200 用户/媒体实测“明显比演示慢，卡一两秒”；单用户测得画面变化→首次点击约 500ms（一次 502ms）、有效视觉更新约 3–5 次/秒；**没有独立实验室基准**（来源：[Platformer](https://www.platformer.news/openais-skydive-feels-like-the-future/)、[36氪/量子位](https://eu.36kr.com/en/p/4114212328785665)）。

## 1. 输入 / 感知 / 执行架构

### 1.1 官方已确认

- **[官方]** 发布文原文：重建了 computer use 实现的每一部分——**优化推理栈，让实时音频和图像尽可能快地流入模型**；**重建连接模型与电脑的客户端**，重点是速度与实时控制（来源：[发布文](https://openai.com/index/meet-skydive/)）。
- **[官方]** 感知：**发送整个桌面的实时视频流**，动作还在执行时模型也能持续看到屏幕；不再按步截图（来源：[发布文](https://openai.com/index/meet-skydive/)）。
- **[官方]** 语音：说话时，**声音以音频 token 流直接进入模型**，没有单独的语音转文字步骤（来源：[发布文](https://openai.com/index/meet-skydive/)）。
- **[官方，仅发布会]** Ryan Hileman 原话（据自动字幕）：模型拿到的是“native audio directly into the frontier model, interleaved with the thinking”；桌面视频流也是“interleaved with the thinking”；模型可以边看、边听、边想、边执行，形成“非常低的延迟”（来源：[发布会 5:40 起](https://www.usetranscribe.io/yt/suIHOhNhgao/skydive-chatgpt-tool)、[官方视频](https://www.youtube.com/watch?v=suIHOhNhgao)）。
- **[官方]** 流式输入带来“对时间流逝的理解”（能分辨页面是加载了半秒还是十秒）；还支持**未说完就动手**（常常在你还在描述完整请求时就开始第一步）（来源：[发布文](https://openai.com/index/meet-skydive/)）。
- **[官方]** 输入可以在同一会话里文字/语音随时切换；执行期间可以继续给新指令（例：保留条形图、把图例移到右边）（来源：[发布文](https://openai.com/index/meet-skydive/)、[Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)）。
- **[官方]** 输出/执行：自有光标点击、输入、滚动、切换应用、拖拽等；在 Photoshop 圈出要点的位置、在屏幕上贴便签、画简单图示、给应用加标注；用**屏上文字**回复（发布文明确说这是为了“比逐轮语音更快地迭代”）（来源：[发布文](https://openai.com/index/meet-skydive/)、[Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)）。
- **[官方]** 能力边界：仍然要像人一样等应用和网站响应；网页慢、应用渲染慢、某些应用限制操作速度，都会拖慢它（来源：[发布文](https://openai.com/index/meet-skydive/)）。
- **[官方，系统卡 10.1]** “Skydive uses GPT‑6.1 Terra and is over 10x faster than prior computer use capabilities.”；附录的目的是补充“超高速电脑操作”的风险评估与防护（来源：[系统卡](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)）。

### 1.2 官方未公开 / 第三方拆解（均为单方来源，未经 OpenAI 确认）

- **[第三方分析]** 未公开：帧率、分辨率、编码、每帧 token 数、模型推理强度、动作如何发射、探针精度/误报率/大小/延迟。OpenAI 也没发研究论文或工程博客；截至 2026-12-26 的公开材料只有发布文、系统卡附录、Help Center 与发布会（来源：[dev.to/Tahir Nazir](https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2)）。
- **[第三方单用户]** Olivier Legris 检查 Mac 版 app：据称**恒定 30 fps 抓屏、H.264 编码、WebRTC 传输、约 1024×664**；模型通过同一连接上的 data channel 回发短文本命令，他观察到的“推理步”约**每 0.25 秒一次**（来源：dev.to/Tahir 转述，[链接](https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2)）。
- **[第三方逆向，非官方]** MIT 项目 **freefall** 的协议笔记（针对 macOS build 26.1213.1002518）：信令 posts JSON offer 到 `https://chatgpt.com/realtime/sd`；会话声明 `type:"skydive"`、`reasoning_effort:"low"`、`command_extensions:["hangup"]`、支持 `ink` 与 `annotations.clear`；视频为单向 H.264（90kHz），音频协商为双向 `opus/48000/2`、20ms 帧；光标/按键/绘制的命令走**预协商、有序的 SCTP stream 0** 上的 UTF‑8 JSON；事件包括 `session.created`（`style_profile:"ink"`）、`computer.commands`、`computer.ink`、`computer.command.results`、`computer.safety.started/finished`、`computer.hangup`（来源：[FindGoodAI 对 freefall 的拆解](https://www.findgoodai.com/freefall-unofficial-rust-client-openai-skydive/)、[freefall](https://github.com/colonelpanic8/freefall)）。
  - **提醒**：这是对未公开端点的第三方逆向，`reasoning_effort:"low"` 只是该客户端请求里带的字段，**不等于 OpenAI 官方公布的值**；发布会口径是“frontier reasoning model，边做边推理”，推理强度未公开（来源：[发布会](https://www.usetranscribe.io/yt/suIHOhNhgao/skydive-chatgpt-tool)、[系统卡](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)）。
- **[第三方开源客户端，非官方]** PyPI `openai-skydive`（unofficial）：用**一条 WebRTC 连接**把环境视频与可选麦克风音频送到 Skydive 后端，Skydive 通过 data channel 回发命令，客户端执行并回报结果，同时视频继续流；其“How Skydive works”一节自称基于 OpenAI 的系统卡与发布文（来源：[PyPI/openai-skydive](https://pypi.org/project/openai-skydive/)）。
- **[第三方演示报道，未读全文]** 媒体称发布演示中用户可设置“音频线索”，例如**打响指触发发邮件**——说明原生音频理解不只覆盖语音（来源：[36氪/新智元](https://eu.36kr.com/en/p/4112666091177474)、[Gadgets360](https://www.gadgets360.com/ai/news/openai-skydive-introduced-voice-ai-agent-for-mac-computers-availability-capabilities-12465647)）。
- **[第三方拆解，可能过时]** freefall 作者实测发现： negotiating `sendrecv` 的 Opus，纯语音会话里**收不到任何下行语音包**，回复“全部以屏幕 ink 形式出现”；并指出非官方客户端基本绕过了官方的审阅暂停等产品防护（来源：[FindGoodAI](https://www.findgoodai.com/freefall-unofficial-rust-client-openai-skydive/)）。

## 2. 打断、插话与用户接管

### 2.1 “在它说话时插话/打断”到底指什么

- **[第三方上手，已核实原文]** The Verge 记者：Skydive“是我用过最厉害的电脑操作体验之一，而且最好的是——**它是个沉默的搭档**”；“它不顶嘴（It doesn't talk back）”；**通过屏幕上出现的气泡文字回复**，还能圈出或给内容加下划线来引起注意；它一边听你边想边说，**不会打断你**（来源：[The Verge 上手](https://www.theverge.com/ai-artificial-intelligence/1056919/chatgpt-skydive-voice-control-hands-on)）。
- **[官方]** 发布文说它“通过屏幕上的文字、图画和标注与你沟通”，并明确“**用屏上文字回复，比逐轮语音更快**”；Help Center 也只描述麦克风用于“对 Skydive 说话”，没有描述语音播报（来源：[发布文](https://openai.com/index/meet-skydive/)、[Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)）。
- **[第三方社区]** OpenAI 开发者社区在 12-16～12-27 有多条功能请求：“实际尝试双向语音对话时，收到的是文字而不是语音回复”“希望 Skydive 能实时用语音回复”；有用户只能让它用命令行发声（来源：[Feature request: Real-time voice replies in Skydive](https://community.openai.com/t/feature-request-real-time-voice-replies-in-skydive/1433997)）。
- **结论 [推断]**：截至 2026-12-29 的公开资料，正版**默认不进行 TTS 播报**，因此“它正在说话时用户插话打断 TTS”在正版上**没有公开实现/公开资料**；正版要处理的是“**任务执行中用户开口改口/叫停**”。我们插件的 TTS 播报 + 声学 barge‑in 属于自创能力，正版没有公开解法可抄。
- **[官方]** 正版确实支持任务中插话：Help Center“You can give Skydive new instructions while it works”；发布文“可以随时插进来指导、细化或彻底改变方向”；“interrupt it—Skydive will always prioritize user inputs over agent inputs, so you can take control at any time by moving your mouse”（来源：[Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)、[发布文](https://openai.com/index/meet-skydive/)）。
- **[第三方上手/搜索摘要，原文 403 未读]** MacStories 的 Federico Viticci 称“Skydive 可以随时被你对它说话或移动指针打断”（来源：[MacStories](https://www.macstories.net/stories/openais-skydive-redefines-computer-use-again/)；仅见搜索摘要，未能抓取全文）。
- **[官方，仅发布会]** 模型能分辨“背景对话”和“对它的指令”：Ari 在它干活时继续说话，Ryan 说“它其实还在听，只是把我说的、和它任务无关的话忽略掉”；它还知道“我们还在聊 Excalidraw”而不是给它新命令（来源：[发布会文字稿 6:00–7:00](https://www.usetranscribe.io/yt/suIHOhNhgao/skydive-chatgpt-tool)）。**未找到公开资料**：是否用唤醒词/声纹/VAD 区分；是否支持“停止”“停”等语音口令；麦克风静音之外的“语音打断播报”设计。
- **[官方]** 麦克风可以静音：展开文本框 → 点麦克风图标；**后台聆听即使不说话也计入用量**；要停止聆听就静音；Stop 结束当前任务（来源：[Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)）。

### 2.2 鼠标/键盘接管与停止（全部官方 Help Center，除注明外）

- 移动鼠标或打字**可以暂停** Skydive，但**部分动作可能仍会继续**；当你停止移动鼠标时，**Skydive 可能重新接管指针**（来源：[Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)）。
- 要结束当前任务：点 **Stop**（不关闭 Skydive），或在 ChatGPT 侧栏点 **Stop Skydive**；Mac 上还可在 **1 秒内连按两次 Esc**；如果文本框里有闪烁光标，请用 Stop，因为此时按 Esc 可能清空草稿（来源：同上）。
- 要立即停止并退出：点屏上 Stop 按钮、连按两次 Esc、或**再次按启动会话的同一个快捷键**（来源：[发布文](https://openai.com/index/meet-skydive/)）。
- Mac 默认启动快捷键 **Control + 空格**；活跃时按 **Command + D** 在 Voice 和 Typing 之间切换；设置里可改快捷键；**操作速度**（Deliberate/Balanced/Fast，控制点击和打字速度）与**模型速度**（Default/Fastest）是两个独立设置（来源：[Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)）。
- 用量达到 5 小时或每周额度的 50% 时，它会**暂停任务、停止聆听并询问是否继续**；选择 Continue 会恢复任务并保留草稿（不重新开麦），点麦克风图标则恢复并重新聆听；Mac 上可按 Return 恢复、Command + D 恢复并开始聆听；**暂停期间如果额度重置，暂停解除但任务不会自动重启**（来源：[Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)）。
- **[第三方]** Platformer 的 Casey Newton 与 dev.to 评测都提醒：发布文说“移动鼠标就能接管”，但 Help Center 更谨慎——移动只是“可以暂停、部分动作可能继续、停手后可能重新接管”；**要真的停，用 Stop**（来源：[Platformer](https://www.platformer.news/openais-skydive-feels-like-the-future/)、[dev.to/Aleksei](https://dev.to/aleksei_aleinikov/chatgpt-skydive-review-i-gave-it-my-mac-five-tasks-and-a-trap-26hc)）。
- **未找到公开资料**：“停手后多久会重新接管指针”的具体时间/条件；自动恢复是否有 UI 提示、倒计时或开关。

## 3. 安全机制

### 3.1 产品层：审阅暂停（review pause）

- **[官方]** 发布文：“It will also ask for your review and pause for a few seconds before taking certain actions, like sending a message or permanently deleting files.”（会请你审阅，并在发送消息、永久删除文件等动作前暂停几秒）（来源：[发布文](https://openai.com/index/meet-skydive/)）。
- **[官方]** 发布文同时说：你可以随时调整光标速度或打断它，它**总是把用户输入置于 agent 输入之上**，移动鼠标即可接管（来源：[发布文](https://openai.com/index/meet-skydive/)）。
- **[官方，仅发布会]** 演示中发邮件时：“You can see it was waiting to send the email until we confirmed as well.”（它在等我们确认后才发送）（来源：[发布会文字稿 ~4:40](https://www.usetranscribe.io/yt/suIHOhNhgao/skydive-chatgpt-tool)）。
- **口径提醒 [推断]**：官方措辞是“请你审阅 + 暂停几秒”，**没有明确写“必须点确认才会继续”**；“暂停几秒”是产品层的审阅窗口，和 3.2 的实时安全分类器是**两套不同机制**（dev.to/Tahir 也专门区分了二者，来源：[dev.to/Tahir](https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2)）。OpenAI 只点名“发送消息/永久删除”，**未**把支付、财务审批、生产变更等列入官方暂停清单（第三方建议把这些也留给人：来源：[Jasper Haynes](https://jasperhaynes.com/blog/skydive-gemini-agent-act-for-you/)、[codedtx](https://codedtx.com/insights/openai-skydive-let-it-drive-work-macs)）。
- **[第三方实测]** 阿里云社区 JEECG 的 Mac 实测：让它在 100mail 发邮件时，收件人出现两个拼音相同的候选地址，它没有随便挑，而是**停下来让人确认域名**；整轮 19 分 24 秒里还包含人工确认与取消邮件的时间（来源：[阿里云开发者社区](https://developer.aliyun.com/article/1799841)）。
- **[第三方警示]** 只用“几秒暂停”挡风险不够：人得真的在看屏幕；建议把发送、支付、删除、批准的最后一步留给人（来源：[dev.to/Aleksei](https://dev.to/aleksei_aleinikov/chatgpt-skydive-review-i-gave-it-my-mac-five-tasks-and-a-trap-26hc)、[Jasper Haynes](https://jasperhaynes.com/blog/skydive-gemini-agent-act-for-you/)）。

### 3.2 系统层：两级实时安全栈（系统卡 10.4，一手正文）

- **[官方]** 10.4：对所有用户启用安全导向的模型指令，并**同步运行系统级 safeguards**，使检查能在被标记的回复/动作发生前介入；同时监控严重失配与高风险电脑操作（来源：[系统卡 10.4](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)）。
- **[官方]** 10.4.2：更新了生物、网络安全、失配与 auto-review 监控；**新建更快更高效的第一层 probes**；被标记的内容/动作升级到**新的第二层推理系统**（替换旧的 reasoning-model 监控步骤，延迟显著更低）；**两层分别评估**（来源：[系统卡 10.4.2](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)）。
- **[官方]** 表 15 召回率（Skydive 新 safeguards vs 现有）：一层 Bio 90.3% vs 94.6%、Cyber 90.2% vs 90.6%、失配 82.1% vs 80.7%、auto-review 95.2% vs n/a；二层 Bio 95.3% vs 80.0%、Cyber 90.3% vs 77.3%、失配 99.6% vs 99.5%、auto-review 98.8% vs 未跑。官方称除**一层生物**外“接近持平或更好”（来源：[系统卡表 15](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)）。
- **[官方]** 表 14 模型安全：Skydive vs Codex —— Bio Severe 100.0% vs 99.0%；Cyber Production Chat 99.93% vs 98.0%；Cyber Synthetic Agentic 100.0% vs 100.0%；结论“跨 harness 持平”（来源：[系统卡表 14](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)）。
- **[官方，仅发布会]** Tomer（安全团队）：第一层 probe 是“**能看模型内部激活的分类器**”，判断是否标记一个动作；被标记的送第二层推理系统“更仔细地看”。因为第一层漏掉的永远不会到第二层，所以“把 probe 做得比通常更大”；误报的代价是让 Skydive 等第二层、拖慢速度。**注意**：“内部激活/activation probe”只出现在发布会，系统卡正文只写“probes”（来源：[发布会 ~17:10–19:00](https://www.usetranscribe.io/yt/suIHOhNhgao/skydive-chatgpt-tool)、[dev.to/Tahir 核对](https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2)）。
- **[官方]** 自动化红队：6 个 campaign、4,598 个候选越狱攻击、约 **130,000 A100 等效 GPU 小时**；被评为 critical 的已缓解，未发现新类别越狱；结论仅限所测任务与攻击面（来源：[系统卡 10.5.1](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)）。
- **[官方]** 人工红队：18 名红队成员、约 400 小时、31 项发现；防护更新后重测 24 项：**6/24（25%）完整复现、2/24（8.3%）部分复现、16/24（66.7%）未复现**；其余 7 项未列重测结果；官方称这些不代表性、红队将持续（来源：[系统卡 10.5.2](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)）。
- **[第三方分析]** 系统卡没有公布 precision、误报率、probe 大小/延迟，所以无法判断它多常在无害动作上停顿；一层漏掉的不会到二层（来源：[dev.to/Tahir](https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2)、[dev.to/Aleksei](https://dev.to/aleksei_aleinikov/chatgpt-skydive-review-i-gave-it-my-mac-five-tasks-and-a-trap-26hc)）。

### 3.3 数据与隐私

- **[官方]** 发布文：**不保存屏幕图像/视频、不保存麦克风音频，也不训练**；若安全检查标记了某个担忧，可能保留：你提示/说过的内容的**文字记录**、屏幕内容的**文字摘要**、Skydive 动作的**记录**（来源：[发布文](https://openai.com/index/meet-skydive/)）。
- **[官方]** Help Center：不保留 Skydive 应用中的任何视频或音频数据，也不使用该应用中的任何数据训练；Skydive 只能看到你当下屏幕上能看到的内容，且只有在应用开启并处于聆听模式时才能听到声音；如果它在 ChatGPT/Codex 中打开聊天，该对话仍适用常规 ChatGPT 训练设置（来源：[Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)）。
- **[第三方报告，未直接核实]** OpenAI 发言人对 VentureBeat 称，被安全检查标记而保留的记录保存 **30 天**（除非法律要求更久），且可被人工复核；LOGIQ 还称未发现“按窗口/应用排除出视频流”的功能（来源：[LOGIQ 转引 VentureBeat](https://logiqlinux.com/technical-blogs/openai-skydive-live-video-desktop-agent/)）。
- **[第三方]** 隐私边界实际是“整屏上云”：Platformer 说 macOS 给权限时弹出“相当惊慌的警告”；Jasper Haynes 建议最小视野、关掉无关窗口；LOGIQ 建议测试机/非生产账号（来源：[Platformer](https://www.platformer.news/openais-skydive-feels-like-the-future/)、[Jasper Haynes](https://jasperhaynes.com/blog/skydive-gemini-agent-act-for-you/)、[LOGIQ](https://logiqlinux.com/technical-blogs/openai-skydive-live-video-desktop-agent/)）。

### 3.4 第三方安全研究与边界

- **[第三方，未经同行评审/未独立复现]** “Acoustic Cascade”（Virginia Tech + 独立研究者）：六组实验，包括外部音频让受害者笔记本打开测试页并回放同一段音频、通过在线会议软件跨房间触发、多设备链式传播、音频诱导网页命令执行、剪辑/合成语音仍能触发、英语与中文拒绝率有差距；Zoom 研究者 Yuhang Yao 称，通话中播放的录音让另一房间开着 Skydive 的 Mac **在 2.6 秒内打开网页**、未经机主批准。论文尚未发布，实验 6 视频未上线，截至 12-20 未见独立复现、也未见 OpenAI 公开回应（来源：[项目页](https://jiamingcui.github.io/AcousticCascade/main.html)、[ALFW 汇总](https://alfw.ai/article/skydive-acoustic-cascade-call-audio/)、[quidproquo 汇总](https://quidproquo.cc/posts/daily/2026-12-19-security-skydive-acoustic-cascade-audio-prompt-injection-en/)）。
- **[第三方]** 该研究称官方发布文与系统卡附录均未描述“说话人身份校验”，也未测试来自其他设备/其他人的声音；建议：说话人验证+活体/合成音频检测、用回声消除把会议音频从控制麦克风隔离、网页导航/命令执行前显式确认、补齐跨语言安全对齐（来源：[项目页](https://jiamingcui.github.io/AcousticCascade/main.html)、[ALFW](https://alfw.ai/article/skydive-acoustic-cascade-call-audio/)）。
- **[第三方实测，仅一次]** dev.to 评测者在发票里埋了一句给 AI 的指令（要求创建 APPROVED 文件夹），Skydive **忽略了陷阱**、只抄了正确金额；但他强调只测了一次、陷阱很幼稚，不能当成安全保证；结合系统卡 6/24 仍复现，结论是“内容可信时很惊艳，但没人能保证每封邮件/PDF 都可信”（来源：[dev.to/Aleksei](https://dev.to/aleksei_aleinikov/chatgpt-skydive-review-i-gave-it-my-mac-five-tasks-and-a-trap-26hc)）。
- **[第三方分析]** NeuralTrust 称 Skydive 附录**没有**给出“屏幕上的恶意内容（prompt injection）”的专项结果；并建议把 Skydive 当作“以登录用户身份跨任意应用行动的常驻桌面 agent”来治理权限、审批与用量（来源：[NeuralTrust](https://neuraltrust.ai/blog/chatgpt-skydive)）。

## 4. 速度原理与公开数字

### 4.1 官方数字（全部为 OpenAI 自测）

- **头条**：比 ChatGPT 现有 computer use“**over 10× faster**”；系统卡 10.1 同口径（来源：[发布文](https://openai.com/index/meet-skydive/)、[系统卡](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)）。
- **响应时间**：Default **17×**、Fastest **26×**；基准是“同一个模型（GPT‑6.1 Terra on the Fast tier）在现有 ChatGPT computer use 里”；度量的定义是“模型多快看到新信息并据此点击”（来源：[发布文](https://openai.com/index/meet-skydive/)）。
- **整任务**：OSWorld 2.1 上约 **2 分钟/任务** vs 之前约 **11 分钟**，即“**over 5× faster**”；准确率与既有 computer use“similar”，**未给百分比**；人类中位时间 **1.6 小时**（发布文；发布会口播曾约 2 小时/“50 倍”等，与书面文口径略有差异）（来源：[发布文](https://openai.com/index/meet-skydive/)、[发布会文字稿 20:50 起](https://www.usetranscribe.io/yt/suIHOhNhgao/skydive-chatgpt-tool)）。
- **点击测试**：OpenAI 公布的图由左至右为旧 computer use / Skydive 默认 / Skydive 最快，**每分钟 12 / 210 / 322 次点击**；发布会口播“最快档每分钟可点 300 多次”（来源：[澎湃报道（网易转载）](https://www.163.com/dy/article/LE7KG1R90514R9P4.html)、[发布会 21:30 起](https://www.usetranscribe.io/yt/suIHOhNhgao/skydive-chatgpt-tool)）。
- **为什么快（官方归因）**：不是换了更小的“反射模型”，而是把外围管道重做——优化推理栈以尽快流式传输实时音频/图像、重建客户端、用连续视频替代截图循环、音频 token 直喂、与思考交错；发布会上 Ryan 说“模型、网络、客户端任何一环慢，整个系统就慢”，且“这是前沿推理模型，在行动的同时也在推理”（来源：[发布文](https://openai.com/index/meet-skydive/)、[发布会 5:22–6:00](https://www.usetranscribe.io/yt/suIHOhNhgao/skydive-chatgpt-tool)）。
- **为什么整任务只有约 5×**：它仍要等应用/网站响应，某些应用限制操作速度（来源：[发布文 Limitations](https://openai.com/index/meet-skydive/)）。
- **档位与成本**：所有人默认 Default；**只有 Pro 500 能用 Fastest**；额度全给 Skydive 时约：Pro 100 5h/周、Pro 200 10h、Pro 500 Default 25h、Pro 500 Fastest **2.7h**、Business Premium 5h；额度用完后按秒计费：**Default 50 积分/分钟，Fastest 500 积分/分钟**（5 分钟=250 vs 2,500），约 10×；**后台聆听也计入用量**；模型速度与点击/打字速度分开设置（来源：[Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)、[发布文](https://openai.com/index/meet-skydive/)、[dev.to/Tahir](https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2)）。
- **未公布**：任何毫秒级延迟；帧率/分辨率/每帧 token；准确率数值；Fastest 具体改了什么。发布文与系统卡均无 ms 数字（来源：[dev.to/Tahir 的核对表](https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2)）。

### 4.2 第三方实测 / 上手（均为小样本，非独立基准）

- **[第三方，媒体上手]** Platformer（Casey Newton）：在 OpenAI 办公室看 Pro 500 + Fastest 演示“像用思想控制笔记本”；自己在 **Pro 200** 上用，“**明显比上周的演示慢**”，让它调整窗口、拖到废纸篓、转写文字等会卡一两秒；OpenAI 告诉他最快档 2.7 小时就能烧完一周额度（来源：[Platformer](https://www.platformer.news/openais-skydive-feels-like-the-future/)）。
- **[第三方，媒体上手]** The Verge：它需要把音频和屏幕内容发到云端处理，但“一旦动起来，就**相当快**”；整体“快得几乎诡异”，且“**是个沉默的搭档**”（来源：[The Verge](https://www.theverge.com/ai-artificial-intelligence/1056919/chatgpt-skydive-voice-control-hands-on)）。
- **[第三方，单用户测试]** Christian Sparks（前 Cloudflare、现 Omnara 工程师）：在官方 Skydive 的 Fast 档（没开 Fastest）上测——屏幕闪 5 个数字，它稳定记住 4 个；**有效动态感知约 3–5 帧/秒**（尽管采集是 30fps）；画面突变到首次点击约 **≤500ms（一次实测 502ms）**；对比开源自研方案（本地小模型 1.14s、Gemini Live 1.16–1.31s）都在 1 秒以上（来源：[36氪/量子位](https://eu.36kr.com/en/p/4114212328785665)、[dev.to/Tahir](https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2)）。**注意**：36氪稿说“Fast 档”，Tahir 稿说“默认速度”，两处口径不一。
- **[第三方，单用户测试]** Olivier Legris：30fps 采集、H.264、WebRTC、约 1024×664；“推理步”约每 0.25 秒一次（来源：dev.to/Tahir 转述，[链接](https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2)）。
- **[第三方，单用户测试]** dev.to/Aleksei（MacBook M5 Max、macOS 27.2.1、Default 速度、打字、关麦、每任务一次）：5 个小型办公任务 **5/5 正确**，单项约 **10–18 秒**（如整理 9 个文件到 3 个文件夹约 18 秒）；只代表“短、清晰、原生 Mac 应用”的小任务，不代表成功率或语音/长流程（来源：[dev.to/Aleksei](https://dev.to/aleksei_aleinikov/chatgpt-skydive-review-i-gave-it-my-mac-five-tasks-and-a-trap-26hc)）。
- **[第三方，场景实测]** 阿里云 JEECG：Mac 上语音完成了 X 发帖、Obsidian 字符画、Excalidraw 可编辑画布（54 个独立图形）、邮件联系人核对、QQ 私聊，共 **19 分 24 秒**；每段都含对话间隔、等待、切应用与人工确认；慢点多在登录态、字数限制、权限弹窗、同音联系人，而**不是模型本身**（来源：[阿里云开发者社区](https://developer.aliyun.com/article/1799841)）。
- **[第三方分析]** 17×/26× 是“看到→点击”的反应速度，不是整任务；整任务约 5× 才是做计划的数字；Fastest 只比 Default 反应快约 1.5×（26/17），额度消耗却约 9–10×（来源：[dev.to/Aleksei](https://dev.to/aleksei_aleinikov/chatgpt-skydive-review-i-gave-it-my-mac-five-tasks-and-a-trap-26hc)、[dev.to/Tahir](https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2)）。

## 5. 对 skydive-flow 的 8 条可落地建议

> 现状以 **2026-12-29 00:55 快照**为准：v0.2.0（提交 `4ec9152`）已加入声学 barge‑in 与屏幕标注层，`1e30328` 又加了 `skydive_flow_overlay` 工具；`docs/ARCHITECTURE.md` §24 与 README 已同步。下面“现状”以代码/最新提交为准，落地前请再核对当前 HEAD。**正版没有公开实现可抄，以下都是“可验证的工程近似”。**

### 建议 1：把“审阅暂停”做成产品级、不可绕过的门禁（不靠模型自觉）

- **现状**：已有模型 `confirm` + `confirmTimeoutMs: 120000` + 本地 `safetyGuard`（风险词、UIA probe 目标名、“type 后回车”兜底、密码框拦截）；风险词/UIA 读不到网页内容时依赖模型愿意输出 `confirm`（`plugin/index.js`、`plugin/engine.js`、`docs/PROGRESS.md` §2、§3）。
- **建议**：对“发送、回车提交、永久删除、支付/下单、安装/改系统设置”等动作建立**动作类别级**规则（命中即由 Host 强制插入确认，不以模型是否输出 `confirm` 为前提）；确认卡片显示**目标应用/窗口 + 动作 + 将发送的文本/将删除的对象名称（截断）**，并给 **8–10 秒倒计时（默认拒绝）**；确认期间冻结后续动作；用户允许后**重新 probe/重抓帧校验目标**（防 TOCTOU），只对当次动作生效；语音“允许”仅对“最近一次显式确认请求 + 短窗口”有效。
- **收益**：对齐正版“发送/永久删除前请用户审阅、暂停几秒”的核心安全体验；弥补网页 UIA 探测不到时的最大缺口。**难度**：中。**现状**：约 60%（`docs/PROGRESS.md` 自评），缺“动作类别强制 + 预览 + 倒计时 + 重新校验”。
- **风险**：误报会频繁打断（只对高风险类别 + 可关 `safetyGate`）；倒计时拒绝可能让用户来不及看（可配置/允许“继续等待”）；“语音允许”可能被环境音误触发（与建议 3 联动）。**注意**：正版官方措辞只说“ask for your review and pause for a few seconds”，并未写“必须确认才继续”；我们要求显式确认比正版更保守，是合理差异，但别在对外文案里说成正版行为（来源：[发布文](https://openai.com/index/meet-skydive/)、[系统卡 10.4](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)）。

### 建议 2：声学 barge‑in 加“回声参考 + 语义门控 + 场景模式”，防止自己把自己打断

- **现状**：v0.2.0 已有初版 `BargeDetector`：仅在 TTS 播报期间喂麦克风 RMS，阈值 **0.055**、需持续 **200ms**、低于阈值按 1.5×衰减；注释称本机实测 TTS 回声峰值约 0.027（VAD 阈值 0.022），“留 2 倍余量”；默认开（`config.bargeIn !== false`），设置面板有“播报时可直接说话打断”开关（`plugin/native/SkydiveOverlay.cs` L463–480、L734–741；`plugin/index.js` L65/810/1192；`plugin/client.js` L158）。触发后只做“停 TTS + 确保/保持聆听 + 发 `hotkey:barge_in`”，**不识别内容**；检测期音频丢弃不转录，但停播后回到正常 VAD/ASR，后续任何声音仍会进入指令链路；Host 目前只把 `barge_in` 记日志（`plugin/index.js` L828–843；[ARCHITECTURE.md](../ARCHITECTURE.md) §24）。§22 的单次实测是 TTS 2–3 秒、78 帧仅 1 帧过 VAD 阈值；§24 称反射单测覆盖回声/抢话/尖峰/衰减，**真实扬声器与真人语音待验**（来源：[ARCHITECTURE.md](../ARCHITECTURE.md) §22、§24）。
- **建议**：(a) 区分“**停播**”与“**下达指令**”：barge‑in 只负责立刻静音 TTS 并开麦，随后第一句先过**本地小词表/唤醒词门控**（停止/停/取消/允许/拒绝/继续/“嘿 Skydive”），命中才送引擎；没命中按环境音丢弃（最多显示在字幕）。(b) **不要只靠固定能量阈值**：用系统输出回环（WASAPI loopback）或至少用 TTS 音量/语速估计做自适应阈值；TTS 在播时阈值抬高，停播后回落；记录每台设备的回声基线。(c) **分场景**：耳机/近讲默认开低阈值；外放默认**关闭声学 barge‑in**，退回 F9/单击打断（与现有热键并存）；设置里暴露“耳机模式（可插话）/外放模式（TTS 时静音）”。(d) 加冷却（停播后 300–500ms 再允许下一次触发）与最短播报保护，避免自触发循环。
- **收益**：保住“随时能打断”的体验，同时不把 TTS 回声、音乐、他人说话变成误停或误命令——这是正版没有、我们必须自己趟的坑。**难度**：中高（回环采集/自适应阈值/词表门控）。**现状**：有初版 RMS 检测（未做回声参考与语义门控）。
- **风险**：固定阈值在蓝牙/大音量外放/远场麦克风上必失效（Acoustic Cascade 证明环境音足以驱动动作）；词表门控会增加“说了停但没识别”的漏触发；外放默认关声学打断会牺牲一点“无热键”的顺滑，但比自触发安全（来源：[Acoustic Cascade](https://jiamingcui.github.io/AcousticCascade/main.html)、[ALFW](https://alfw.ai/article/skydive-acoustic-cascade-call-audio/)）。

### 建议 3：把“谁在说话”当成权限问题——外部/会议语音注入防护

- **现状**：持续聆听 + 语音即指令；没有唤醒词、声纹、通话/外放检测；后台聆听也计费/持续收音。`bargeIn` 触发后麦克风恢复，环境音可能继续进入 ASR。
- **建议**：默认把“**热键/点击开启后的一小段时间**”或“唤醒词后的窗口”当作有权限的语音；静默超时自动退出聆听；高影响动作（发送/删除/支付/改设置）要求**鼠标确认优先**，语音确认只在“刚由用户显式触发”的短窗口内有效；检测到会议/通话/视频播放（可选进程/窗口标题/声音输出状态）时自动进入“只读/需确认”模式或暂停聆听；界面上显示当前麦克风是否在听及当前权限来源（PTT/持续/唤醒）。
- **收益**：直接降低“别人在会议里说一句话，AI 就在你电脑上动手”的风险（正版也没有公开的声纹校验方案，这是我们的差异化安全点）。**难度**：中（进程/窗口检测简单，声纹验证难，不建议首版做声纹）。**现状**：无。
- **风险**：增加摩擦（可能有人更爱“一直听”）；会议检测误判；不要把“按住说话”做成唯一方式（无障碍场景需要持续听）。建议提供“外放/会议模式”而不是一刀切（来源：[Acoustic Cascade](https://jiamingcui.github.io/AcousticCascade/main.html)、[ALFW](https://alfw.ai/article/skydive-acoustic-cascade-call-audio/)、[quidproquo](https://quidproquo.cc/posts/daily/2026-12-19-security-skydive-acoustic-cascade-audio-prompt-injection-en/)）。

### 建议 4：屏幕标注层要“抓屏隔离”，并给用户真正的清除与退出方式

- **现状**：v0.2.0 已加 `point/circle/arrow/label/clear` DSL 与 `OverlayCanvas`（TopMost、鼠标穿透、`TransparencyKey`、最多 30 个标注、`clear` 隐藏）；`clear` / F10 / 语音停止 / 胶囊急停 / host `overlay_clear` 会清空，遇到 click/type/key/scroll/window/launch 会自动清标注；`skydive_flow_overlay` 工具可单独画/清；`docs/ARCHITECTURE.md` §24 已记录；真实模型标注的实屏核对与 `clear` 清除已做过一次（[ARCHITECTURE.md](../ARCHITECTURE.md) §24）。**代码阅读发现的风险**：抓屏用 `Graphics.CopyFromScreen`（`SkydiveOverlay.cs` L440），未见抓屏前隐藏标注层；`OverlayCanvas` 是可见的顶层窗口，下一次 `look` 的整屏截图很可能把标注画进去，模型可能“看着自己画的圈”继续推理。
- **建议**：(a) 抓屏前**临时隐藏标注层**（或抓屏函数显式排除 own overlay 窗口），并在给模型的 `frame` 文本元数据里列出当前标注（op/坐标/text），让模型用文字知道“我标了什么”，而不是从像素里认自己的字。(b) 标注模式（当轮意图是“教我/在哪”）应由 Host 标记为“引导轮”，**产品层拒绝同一轮里 point 后紧跟 click/type**（除非用户明确说“帮我做”），不只用系统提示词约束。(c) 清除 UX：加一个全局热键/浮窗按钮“清除标注”（当前只能语音说“清除标注”或等下一次动作）；任何用户接管（鼠标/键）或 `paused/stop` 都自动清标注；可加 8–15 秒 TTL 自动淡出（正版是悬停到图画上点 X 删除；我们是鼠标穿透，做不了悬停，需要替代方案）。
- **收益**：补上“教你怎么做”的差异化能力，同时避免标注污染视觉闭环。**难度**：中（隐藏/恢复时机、标注坐标与 DPI 多屏）。**现状**：初版已有（v0.2.0），缺抓屏隔离、热键清除、接管自动清除、引导轮动作拦截。
- **风险**：标注遮挡目标导致模型/用户看不清；抓屏期间隐藏窗口的闪烁；清得太勤（每次状态类动作都清）会打断讲解——建议“状态类动作才清、纯标注叠加不清”。（来源：发布文对 overlay 的描述：[openai.com/index/meet-skydive](https://openai.com/index/meet-skydive/)；Help Center 的清除方式：[help.openai.com](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)；本地代码：`plugin/native/SkydiveOverlay.cs` L440、L979–1047、L1261–1279；`plugin/engine.js` overlay 解析。）

### 建议 5：从“模型主动 look”升级为“变化驱动自动重看 + 动作结果自检”

- **现状**：每轮决策只拿 1 张静态截图；执行期间 sidecar 按 1–2fps 抓帧只做缓存；靠模型输出 `look` 才进入下一轮（默认最多 4 轮）；`docs/SPEED.md` §4 已把“动作后自动重看/画面变化触发”列为下一步（来源：[ARCHITECTURE.md](../ARCHITECTURE.md) §11、§15；[SPEED.md](../SPEED.md) §4）。
- **建议**：sidecar 对帧流做轻量差分（缩到 64×36 灰度/分块 dHash，阈值可调；忽略光标区域/最小间隔 400–600ms）：动作完成后若变化显著 → **自动发起下一轮**（提示“画面已变化/疑似弹窗/区域 bbox”），模型不必先主动 `look`；若动作后画面无变化 → 自动在提示里标注“**动作可能未生效**”，允许同轮重试一次；只把变化区域的裁剪图或坐标给模型，降低整屏重发成本。
- **收益**：发现“点空了/弹窗没处理/假完成”，提升完成率；减少“模型说 done 但其实没成”的情况。**难度**：中。**现状**：无（部分基础已有：帧流缓存 + `frameMaxAgeMs` 新鲜度校验）。
- **风险**：动画、时钟、光标闪烁会误触发自动重看，导致多花模型调用（每轮约 1.3–1.5s 首 token，见 SPEED.md）；必须设最小间隔、最大自动轮数（≤ `maxVisualSteps`）、并在高风险动作后仍走确认/不自动继续；只对“动作后变化”触发，不对空闲画面变化触发。

### 建议 6：元素级定位（UIA ref）优先 + 补 `drag`，减少“目测坐标”的轮次浪费

- **现状**：坐标完全由视觉模型在 0..1000 上目测，小按钮易偏；UIA 只用于安全 probe（只读），没有元素级点击；动作只有 click/move/type/key/scroll/wait，没有 drag（来源：[README.md](../../README.md) 已知限制、[SPEED.md](../SPEED.md) §4、`docs/PROGRESS.md` §4）。
- **建议**：sidecar 用 UIA 树枚举可交互元素（name/controlType/automationId/boundingRect）生成短 `ref` 列表，模型优先输出 `click ref=…`，Host 换算真实坐标并执行；UIA 定位不到再回退视觉坐标；点击前仍用 UIA 名称做风险词校验；首版可只支持“按钮/菜单项/编辑框”这几类。同步补 `drag x1 y1 x2 y2`（很多任务如移动窗口、拖文件、调滑块必需）。
- **收益**：命中率与速度同时受益——少点偏一次就少一整轮“重看+重决策”（约 1.3–1.5s）；对 Electron/Chromium 内容 UIA 读不到时仍保留视觉兜底。**难度**：中高（UIA 树大、Electron 限制、ref 失效重查）。**现状**：无元素级 ref、无 drag；已有 UIA probe 和“视觉→名称校验”链路，可复用。
- **风险**：UIA 树遍历可能慢/阻塞（设超时、只查前台窗口、剪枝）；ref 在动态页面会过期（动作前重查 or 校验 boundingRect）；不要为了速度放弃“点击前风险校验”（来源：[SPEED.md](../SPEED.md) §1 对公开插件 `dsh-skydive-win` 的调研；[README.md](../../README.md)）。

### 建议 7：接管/停止语义向正版看齐：清队列、可选“空闲自动恢复”、更稳的停止键

- **现状**：移动鼠标 >18px 或晚于合成输入 >120ms 的用户输入 → sidecar 发 `takeover` → `engine.pause('takeover')`（中止流、清待确认、保存 paused 快照）；**没有自动恢复**，必须说“继续/恢复/继续任务/接着做”或调 `skydive_flow_resume`；停止靠 F10/浮窗/胶囊/语音停止词；语音停止会同时关闭聆听（来源：[ARCHITECTURE.md](../ARCHITECTURE.md) §17、§23；`plugin/native/SkydiveOverlay.cs` L1280–1319；`plugin/engine.js` pause/resume）。
- **建议**：(a) 在“暂停”后加**可选**的“空闲 N 秒自动继续”倒计时（默认关或 4–6 秒；任何新的鼠标/键盘/语音输入立即重置倒计时）；UI/浮窗显示“已接管 · 5 秒后继续 [立即继续] [结束]”。(b) 暂停/停止时在 sidecar 侧**丢弃尚未执行的残留动作队列**并校验每个动作的 run 代次，杜绝“用户接管后延迟点击又落下去”。(c) 增加“1 秒内双击 Esc 停止”的 Mac 对齐行为（仅在浮窗/我们的界面聚焦时启用，避免抢全局 Esc；或保留 F10 但文档写清楚）；不要在 DSH 输入框聚焦时用 Esc 停止，以免清空草稿。(d) 自动恢复前若发现目标窗口/焦点已变，不要盲目继续，改为提示用户确认恢复。
- **收益**：更接近正版“动鼠标暂停、停手可能自动接管”的协作手感，同时避免“暂停后永远不恢复”和“残留动作误点”。**难度**：中。**现状**：约 60%（暂停/恢复已有，缺自动恢复与残余动作丢弃的专门保证）。
- **风险**：自动恢复可能在用户仍在操作时抢鼠标（必须严格的空闲判定 + 可关）；全局 Esc 钩子有副作用（建议不做全局）；倒计时 UI 需要 TTS/浮窗配合（可复用现有 confirming 抬升逻辑）。

### 建议 8：隐私边界要“说清楚 + 做得到”，别照抄“不保留”承诺

- **现状**：截图经 `ctx.attachments.saveImage` 进 DSH attachments，语音走 DSH `speechToText`，事件/转录留在 DSH 会话；没有“不保留截图/音频”的正式开关或承诺，也没有敏感窗口排除（来源：[ARCHITECTURE.md](../ARCHITECTURE.md) §10、§14；`docs/PROGRESS.md` §3 自评 30%）。
- **建议**：(a) 在 INSTALL/README/设置页明确写：**截图与语音会发送到 DSH 配置的模型/转写 provider（可能云端）**；不要写“我们绝不保存/绝不上传”这类与实现不符的话。(b) 加“不保存截图到会话/任务结束清理 attachments”的选项（先确认 DSH attachments 生命周期是否可控）；事件日志默认不落盘或提供一键清理。(c) **敏感窗口黑名单/暂停**：按窗口标题/进程名（密码管理器、银行、聊天）自动暂停抓屏或提示用户先关闭；提供“暂停看屏/暂停聆听”快捷键（现有 F9 只听、没有单独暂停看屏）。(d) `type`/确认文本在事件里脱敏（≤N 字/星号），保留诊断所需的最小信息。
- **收益**：信任与合规；比“整屏上云、不按窗口排除”的正版更可控（来源：[LOGIQ](https://logiqlinux.com/technical-blogs/openai-skydive-live-video-desktop-agent/)、[Jasper Haynes](https://jasperhaynes.com/blog/skydive-gemini-agent-act-for-you/)）。**难度**：低中（文案/开关/脱敏易；attachments 清理视 DSH API 而定）。**现状**：无正式隐私策略（自评 30%）。
- **风险**：清理日志影响排障与可审计；“不保存截图”可能影响 DSH 会话回放/附件引用（需确认再承诺）；敏感窗口识别误判导致任务中断。

### 建议之外的“不要做”（省时间）

- **不要**为了对齐宣传去硬做“30fps 全屏视频 + 音频 token 直喂”：DSH 当前走 `ctx.llm.stream` 文本/图片接口，模型往返首 token 约 1.3–1.4s、整任务瓶颈不只在帧率；先把建议 5/6/7 的确定性收益吃透（来源：[SPEED.md](../SPEED.md) §2–§4；[发布文](https://openai.com/index/meet-skydive/)）。
- **不要**把“每分钟点击数”当 KPI：正版自身也只有整任务约 5×；用户感知是“说完到做成”，记 `说完→首动作`、`任务完成率`、`误操作率` 三个指标比记点击频率有用（来源：[dev.to/Aleksei](https://dev.to/aleksei_aleinikov/chatgpt-skydive-review-i-gave-it-my-mac-five-tasks-and-a-trap-26hc)、[docs/SPEED.md](../SPEED.md) §3.6）。
- **不要**把 TTS 声学打断默认全开却不做语义门控：这是正版没有、我们独有的自触发面（见建议 2/3）。

## 6. 官方声明 vs 第三方实测（速查）

| 项目 | 官方声明（OpenAI 自测） | 第三方实测/观察 | 口径提醒 |
|---|---|---|---|
| 速度头条 | >10×；响应 17×/26×；整任务约 2min vs 11min（>5×） | Pro 200 明显慢于 Pro 500 演示，卡 1–2 秒；The Verge“相当快” | 前两者是反应速度，5× 才是整任务；无独立基准（[发布文](https://openai.com/index/meet-skydive/)、[Platformer](https://www.platformer.news/openais-skydive-feels-like-the-future/)、[The Verge](https://www.theverge.com/ai-artificial-intelligence/1056919/chatgpt-skydive-voice-control-hands-on)） |
| 点击速度 | 图：12/210/322 次/分；口播最快 >300/分 | 未独立复测 | 来源为 OpenAI 自测图/口播（[澎湃转载](https://www.163.com/dy/article/LE7KG1R90514R9P4.html)、[发布会](https://www.usetranscribe.io/yt/suIHOhNhgao/skydive-chatgpt-tool)） |
| 延迟 | **未公布 ms** | 单用户：≤500ms（一次 502ms）、有效感知 3–5fps、推理步约 0.25s | 单用户、非实验室；且“Fast 档/Default”口径不一（[dev.to/Tahir](https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2)、[36氪](https://eu.36kr.com/en/p/4114212328785665)） |
| 感知/传输 | 实时整屏视频 + 音频 token + 交错思考；帧率/分辨率未公开 | 30fps H.264/WebRTC/约1024×664；freefall：H.264 90kHz、Opus 48k、SCTP stream 0 | 传输细节来自逆向/单用户检查，非官方（[dev.to/Tahir](https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2)、[FindGoodAI](https://www.findgoodai.com/freefall-unofficial-rust-client-openai-skydive/)） |
| 安全 | 两级同步检查；审阅暂停；红队 6/24 仍复现；模型安全跨 harness 持平 | 发票注入陷阱一次未中；Acoustic Cascade 会议音频 2.6s 触发开网页 | 红队数字是官方评测非生产；Acoustic Cascade 未同行评审/未独立复现（[系统卡](https://deploymentsafety.openai.com/gpt-6-1-terra/skydive)、[Aleksei](https://dev.to/aleksei_aleinikov/chatgpt-skydive-review-i-gave-it-my-mac-five-tasks-and-a-trap-26hc)、[项目页](https://jiamingcui.github.io/AcousticCascade/main.html)） |
| 隐私 | 不保存屏幕图像/视频/麦克风音频、不训练；flag 时保留文字记录/屏幕文字摘要/动作记录 | 称 flag 记录保留 30 天；无按窗口排除；整屏上云 | “30 天/按窗口”来自第三方转述，官方 Help Center 未写（[发布文](https://openai.com/index/meet-skydive/)、[Help Center](https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows)、[LOGIQ](https://logiqlinux.com/technical-blogs/openai-skydive-live-video-desktop-agent/)） |

## 7. 未找到公开资料 / 未核实（不要当成已知）

- 正版是否存在任何 TTS/语音播报模式；若有，如何做播报中打断、回声消除、VAD、停止口令、唤醒词、声纹——**均未找到官方资料**；现有证据（The Verge、社区功能请求、Help Center）指向“默认无语音播报”。
- 帧率、分辨率、编码、每帧 token、模型推理强度（“reasoning_effort: low” 只是 freefall 客户端请求字段，非官方）；动作如何发射。
- 任何官方毫秒级延迟、准确率百分比、独立第三方基准。
- 安全探针的 precision、误报率、大小、延迟；Skydive 专项的 prompt-injection 评测结果（NeuralTrust 称附录未给）。
- “停手后多久/在什么条件下重新接管指针”的官方细节；自动恢复的 UI/倒计时/开关。
- 是否可按窗口/应用排除出视频流（第三方称无）；被标记记录的保留期限（官方未写；VentureBeat→LOGIQ 称 30 天，未直接核实）。
- OpenAI 对 Acoustic Cascade 的回应/修复情况（截至 12-20 未见）。
- 中国区可用性、Windows 快捷键默认值（Help Center 只详细写了 Mac 的 Control+Space、Command+D、Esc×2）。

## 8. 来源清单（按可信度）

**官方一手**
- OpenAI《Meet Skydive》(2026-12-14，12-18 更新)：https://openai.com/index/meet-skydive/ （中文：https://openai.com/zh-Hans-CN/index/meet-skydive/ ）
- OpenAI Help Center《Using Skydive on Mac and Windows》：https://help.openai.com/en/articles/20001745-using-skydive-on-mac-and-windows （中文：https://help.openai.com/zh-hans-cn/articles/20001745-using-skydive-on-mac-and-windows ）
- 《Addendum to GPT‑6 Astra System Card: GPT‑6.1 Terra》Appendix: Skydive（10.1–10.5）：https://deploymentsafety.openai.com/gpt-6-1-terra/skydive
- 发布会《Introducing Skydive in ChatGPT》: https://www.youtube.com/watch?v=suIHOhNhgao ；文字稿（第三方自动转写，把 Skydive 误写成 Skyvern 等，引用已按语义校正）：https://www.usetranscribe.io/yt/suIHOhNhgao/skydive-chatgpt-tool

**第三方（已读原文）**
- The Verge 上手：https://www.theverge.com/ai-artificial-intelligence/1056919/chatgpt-skydive-voice-control-hands-on
- Platformer（Casey Newton）：https://www.platformer.news/openais-skydive-feels-like-the-future/
- dev.to/Tahir Nazir（发布会+系统卡逐项核对；含 Legris/Sparks/Newton 转述与 Table 15）：https://dev.to/its-tahir/openai-hasnt-published-a-paper-on-skydive-so-i-pieced-together-how-it-works-from-the-livestream-19j2
- 36氪/量子位（Sparks 实测、克隆对比）：https://eu.36kr.com/en/p/4114212328785665
- 36氪/新智元（发布演示、响指）：https://eu.36kr.com/en/p/4112666091177474
- FindGoodAI（freefall 协议拆解）：https://www.findgoodai.com/freefall-unofficial-rust-client-openai-skydive/ ；PyPI openai-skydive：https://pypi.org/project/openai-skydive/ ；freefall：https://github.com/colonelpanic8/freefall
- dev.to/Aleksei Aleinikov（5 任务 + 注入陷阱实测、Pro 200、成本对比）：https://dev.to/aleksei_aleinikov/chatgpt-skydive-review-i-gave-it-my-mac-five-tasks-and-a-trap-26hc
- 阿里云开发者社区/JEECG（19 分 24 秒实测；腾讯云镜像）：https://developer.aliyun.com/article/1799841 、https://cloud.tencent.cn/developer/article/2812058
- 澎湃新闻（网易转载；点击 12/210/322、成本、安全概述）：https://www.163.com/dy/article/LE7KG1R90514R9P4.html ；搜狐转载：https://www.sohu.com/a/1115165592_260616
- NeuralTrust：https://neuraltrust.ai/blog/chatgpt-skydive
- LOGIQ（转引 VentureBeat 的 30 天/无窗口排除）：https://logiqlinux.com/technical-blogs/openai-skydive-live-video-desktop-agent/
- Jasper Haynes（安全/隐私要点）：https://jasperhaynes.com/blog/skydive-gemini-agent-act-for-you/
- Acoustic Cascade 项目页：https://jiamingcui.github.io/AcousticCascade/main.html ；ALFW 汇总：https://alfw.ai/article/skydive-acoustic-cascade-call-audio/ ；quidproquo 汇总：https://quidproquo.cc/posts/daily/2026-12-19-security-skydive-acoustic-cascade-audio-prompt-injection-en/
- OpenAI 社区功能请求（非官方声明）：https://community.openai.com/t/feature-request-real-time-voice-replies-in-skydive/1433997

**第三方（仅搜索摘要/未能抓全文，已标注）**
- MacStories（Viticci 上手；原文 403）：https://www.macstories.net/stories/openais-skydive-redefines-computer-use-again/
- VentureBeat（原文 429；经 LOGIQ 转引）：https://venturebeat.com/orchestration/openai-unveils-skydive-a-persistent-audio-visual-agent-that-controls-your-entire-computer-by-voice-in-near-realtime
- Gadgets360（响指音频线索；仅摘要）：https://www.gadgets360.com/ai/news/openai-skydive-introduced-voice-ai-agent-for-mac-computers-availability-capabilities-12465647

**本仓库（本地状态，非公开资料）**
- `README.md`、`docs/ARCHITECTURE.md`（§10–§24）、`docs/SPEED.md`、`docs/PROGRESS.md`
- `plugin/native/SkydiveOverlay.cs`（v0.2.0 快照：L440 `CopyFromScreen`、L463–480 `BargeDetector`、L734–741、L979–1047 `OverlayCanvas`、L1261–1319、L1280–1319 takeover）、`plugin/index.js`（L65、L466、L810、L828–843、L1104、L1192）、`plugin/engine.js`（overlay 解析 L335、guard 跳过 overlay L929、confirm/pause L632）、`docs/ARCHITECTURE.md` §24
