/**
 * Skydive Flow — DSH Host 插件入口。
 *
 * - 提供 '/skydive-flow' RPC 通道给 Client 浮层（状态、开始/停止、文本指令、确认）。
 * - 启动原生 sidecar（SkydiveOverlay.exe）：全局热键、后台收音、抓屏、键鼠执行。
 * - 用 DSH 的 ctx.llm.stream（thinking off）做流式微动作决策；ctx.speechToText 做语音识别。
 */
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdirSync, copyFileSync, statSync, readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { readdir as readdirAsync } from 'node:fs/promises'
import { SkydiveFlow, assessRisk, looksLikeMessageInput, buildInstantPlan, extractAppLaunchQuery, pickAppShortcut, classifyConfirmReply, isStopCommand, stripWakeWord, looksLikeActionRequest, looksLikeCompletionClaim } from './engine.js'
import { SidecarBridge } from './sidecar.js'

const MODULE_DIR = dirname(fileURLToPath(import.meta.url))
export const name = 'skydive-flow'
export const VERSION = '0.1.0'
export const inject = ['llm', 'connection', 'webServer']

const SYSTEM_PROMPT = [
  '你是「Skydive Flow」实时桌面操作员。用户正在用语音/文字指挥你操作他的 Windows 桌面。',
  '你只输出动作 DSL：一行一条命令，禁止解释、禁止 markdown、禁止代码块。',
  '可用命令（坐标是 0..1000 归一化屏幕坐标，左上 (0,0)，右下 (1000,1000)）：',
  '  click x y           左键单击',
  '  click right x y     右键单击',
  '  click double x y    双击',
  '  move x y            移动鼠标',
  '  type 文本           键入文本',
  '  key ctrl+c          组合键',
  '  scroll dx dy        滚动',
  '  wait 500            等待毫秒',
  '  say 文本            对用户说一句话',
  '  confirm 文本        高危动作前停下等待用户确认',
  '  done                任务结束',
  '  look 备注           需要再看动作后的新画面：自动重新截图并继续同一任务（多步任务用）',
  '  point x y [说明]    在屏幕 (x,y) 画圈点标注（可带一行说明气泡）——指出位置、教用户时用',
  '  circle x y [说明]   圈出某点；circle x1 y1 x2 y2 [说明] 圈出一个矩形区域',
  '  arrow x1 y1 x2 y2 [说明]  画箭头，从 (x1,y1) 指向 (x2,y2)',
  '  label x y 文本      在屏幕 (x,y) 显示文字批注气泡',
  '  clear               清除屏幕上的所有标注',
  '规则：',
  '1. 只有用户明确要求操作电脑（移动/点击/输入/打开等）时才执行 click/type/key 等动作。若用户只是闲聊、抱怨、评价、提问或测试你的反应，不要操作桌面（不要 guess / 不要试探性点击），只用 say 简短回答（≤20 字）然后 done。完成后必须输出 done。',
  '2. 删除、发送消息、付款、安装、修改系统设置等高危动作前必须先 confirm。',
  '3. 如果本轮消息附带了桌面截图，你可以直接看截图：坐标用 0..1000 归一化，对应整张截图（左上 0,0，右下 1000,1000）。先观察截图上的真实界面再决定动作，不要编造截图上没有的控件位置。',
  '4. 如果没有附带截图，不要编造控件位置；只执行用户明确描述的简单动作（例如移动到屏幕中心、双击已知位置）。',
  '5. 你只能依据当前这一张截图判断；做了一批动作后，如果还需要看新画面才能继续或确认结果，就输出 `look 备注`（系统会自动重新抓帧并让你继续决策）。不要用 done 代替 look；done 只表示任务已全部完成。单步简单任务直接 done。多步任务每轮做 1~3 个动作后就 look，避免在旧截图上盲点。',
  '6. 坐标必须是 0..1000 的归一化整数（不要输出像素坐标，不要写 x= y= 形式，也不要输出 button=left/count=1 之类）。窗口的最小化/最大化/关闭按钮通常在窗口右上角标题栏，点击前先确认它在截图上的确切位置。',
  '7. 不要输出任何 DSL 之外的内容。',
  '8. 除非用户明确要求在某处输入具体文字，否则绝对不要用 type/key 往任何输入框里打你自己的回复、解释或元话语（不要把 say 的内容再 type 一遍，也不要在用户没要求时点输入框/Ctrl+A）。',
  '9. say 尽量不超过 20 字，直接、口语化；不要复述用户的话，不要自述“我马上/我先记下/我再看看/抱歉刚才”等过程性话术。',
  '10. 拿不准用户是不是在要求操作电脑时，按对话处理（只 say）；不要为了试探而执行任何桌面动作。',
  '11. “怎么做/在哪里/教我/演示给我看”这类请求是指导模式：只用 point/circle/arrow/label 在屏幕上把要点的位置标出来（坐标 0..1000），再 say 一句简短说明，然后 done；不要替用户点击或输入（除非用户明确说“你帮我做”）。开始一段新讲解时先输出 clear。用户说“清除标注”时输出 clear。',
  '12. point/circle/arrow/label/clear 只是屏幕叠加标注：不会移动鼠标、不会点击、不需要 confirm；不要用它们假装已经执行了操作。',
  '13. 绝对不要谎报完成：如果你这一轮没有实际执行任何 click/type/key/scroll/window/launch 等动作，就不能说“已最小化/已打开/已关闭/已移动/已完成/搞定了”。只能如实说没有执行，或说明你只给了操作说明。',
  '14. 用户直接下命令（“最小化/最大化/关闭/打开/移动/点击/输入…”等）时，直接输出对应动作去执行；只有用户明确问“怎么做/教我/在哪里/指给我看/演示给我看”时，才用 point/circle/arrow/label 讲解而不动手。',
  '15. `window minimize` 只最小化当前最上层（前台）窗口；“把最上层/当前/桌面上的窗口最小化”或口语“最小化桌面”都用 `window minimize`。`key win+d` / “显示桌面”会收起所有窗口，只有用户明确说“显示桌面/最小化所有窗口/收起全部窗口”时才用。`win+shift+m` 是“恢复已最小化的窗口”，不是最小化，最小化相关请求不要用它。',
  '16. 用户说“把刚刚/刚才最小化的窗口（界面）打开/恢复/重新打开”时，用 `window restore_last`（精确恢复最近一次被最小化的那个窗口）；不要用 `window restore`（那只还原当前前台窗口），也不要用 `win+shift+m`（会恢复所有最小化窗口）。只有用户明确要求“恢复所有最小化窗口”时才用 `key win+shift+m`。',
].join('\n')

function clampModelError(err) { return String(err?.message ?? err) }

export function apply(ctx, config = {}) {
  const log = (...args) => {
    try { ctx.logger?.info?.(`[skydive-flow] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`) } catch {}
  }
  const settingsDir = join(homedir(), '.dsh-skydive-flow')
  const settingsFile = join(settingsDir, 'config.json')
const SETTINGS_KEYS = ['tts', 'partialAsr', 'reflect', 'safetyGate', 'bargeIn', 'floatingBar', 'wakeWord', 'protectedApps', 'reflectTimeoutMs', 'maxVisualSteps', 'earlyMinChars', 'earlyActionPattern',
    'language', 'asrProvider', 'reasoningEffort', 'reflectReasoningEffort', 'visionModel', 'visionProvider', 'maxActionsPerRun', 'partialCommitMinIntervalMs']
  let savedSettings = {}
  try {
    if (existsSync(settingsFile)) {
      const parsed = JSON.parse(readFileSync(settingsFile, 'utf8'))
      if (parsed && typeof parsed === 'object') savedSettings = parsed
    }
  } catch (err) { log('load settings failed:', clampModelError(err)) }
  config = { ...savedSettings, ...config }
  const dataDir = config.root || join(homedir(), '.dsh-skydive-flow')
  // 运行目录：~/.dsh-skydive-flow/bin。直接从 DSH 工作区（可能含中文路径）运行 native exe 时，
  // SetCursorPos 会失败(ERROR_INVALID_HANDLE)；部署到用户主目录后正常。首次加载自动复制。
  const pkgExe = join(MODULE_DIR, 'native', 'SkydiveOverlay.exe')
  const deployDir = join(homedir(), '.dsh-skydive-flow', 'bin')
  const deployExe = join(deployDir, 'SkydiveOverlay.exe')
  function resolveExe() {
    if (config.sidecar) return config.sidecar
    try {
      if (existsSync(pkgExe)) {
        const needCopy = !existsSync(deployExe)
          || statSync(pkgExe).size !== statSync(deployExe).size
          || statSync(pkgExe).mtimeMs > statSync(deployExe).mtimeMs
        if (needCopy) {
          mkdirSync(deployDir, { recursive: true })
          copyFileSync(pkgExe, deployExe)
        }
      }
    } catch (err) {
      log('sidecar deploy copy failed:', clampModelError(err))
    }
    if (existsSync(deployExe)) return deployExe
    return pkgExe
  }
  const exePath = resolveExe()
  const eventsBuf = []
  let seq = 0
  let listenOn = false
  let disposed = false
  let latestStreamFrame = null
  let streamFrameCount = 0
  let lastFinalUtt = -1
  let consumedControlUtt = -1 // 这条语音已经在 partial 阶段被当成控制口令（停止/允许/拒绝/继续）消费：它的 final 不能再当新指令送模型
  let asrPrefDisabledUntil = 0 // 首选 asrProvider 失败后的冷却截止时间
  let lastPartial = { utt: 0, text: '', at: 0, ms: 0 } // 同一句最新的 partial 转写（final 为空时兜底）
  let partialInFlight = false
  let partialAbort = null
  let pendingPartial = null
  let partialDiagLogged = false
  let lastPartialUtt = -1
  let lastQueuedPartialMs = -1

  const pushEvent = (ev) => {
    const item = { seq: ++seq, ts: Date.now(), ...ev }
    eventsBuf.push(item)
    if (eventsBuf.length > 120) eventsBuf.splice(0, eventsBuf.length - 120)
    try { ctx.emit?.('skydive-flow/event', item) } catch {}
  }
  const recentEvents = () => eventsBuf.slice(-40)

  // 最近一次“语音触发 → 首个模型 token / 首动作 / 完成”的时延快照，用于核对速度优化效果。
  function computeLatency() {
    let ti = -1
    for (let i = eventsBuf.length - 1; i >= 0; i--) {
      if (eventsBuf[i].kind === 'metric' && eventsBuf[i].name === 'ttft') { ti = i; break }
    }
    if (ti < 0) return null
    const metric = eventsBuf[ti]
    let trig = null
    for (let i = ti - 1; i >= 0; i--) {
      const k = eventsBuf[i].kind
      if (k === 'final' || k === 'partial_commit') { trig = eventsBuf[i]; break }
    }
    if (!trig) {
      // 文字输入（skydive_flow_run / 胶囊）没有 final/partial_commit，用进入 deciding 的时刻作为起点。
      for (let i = ti - 1; i >= 0; i--) {
        if (eventsBuf[i].kind === 'state' && eventsBuf[i].state === 'deciding') { trig = eventsBuf[i]; break }
      }
    }
    if (!trig) return null
    const after = eventsBuf.slice(ti + 1)
    const firstAction = after.find((e) => e.kind === 'action')
    const done = after.find((e) => e.kind === 'done')
    return {
      trigger: trig.kind,
      source: metric.instant ? 'instant' : 'model',
      ttftMs: metric.ms,
      prepareMs: typeof metric.prepareMs === 'number' ? metric.prepareMs : null,
      firstActionMs: firstAction ? firstAction.ts - trig.ts : null,
      doneMs: done ? done.ts - trig.ts : null,
      actionCount: after.filter((e) => e.kind === 'action').length,
      pending: !done,
    }
  }

  const bridge = new SidecarBridge({ exePath, log })
  const sidecarAvailable = () => existsSync(exePath)

  // 开始菜单 + 桌面的本地 .lnk 索引：“打开微信/记事本”这类命令即时启动，不调用模型。
  // 扫描可能要 1 秒以上（OneDrive/杀软），所以：首次同步建索引；之后 stale-while-revalidate（旧表立即可用，后台异步刷新，5 分钟 TTL），绝不阻塞语音指令。
  let appIndexAt = 0
  let appIndexItems = []
  let appIndexRefreshing = false
  const APP_ROOTS = () => [
    join(homedir(), 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    process.env.ProgramData ? join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs') : '',
    join(homedir(), 'Desktop'),
    process.env.PUBLIC ? join(process.env.PUBLIC, 'Desktop') : '',
  ].filter(Boolean)
  function appBuiltins() {
    // 现代 Windows 的记事本/计算器/画图等是商店应用，不在开始菜单的 .lnk 里：内置几个系统工具（sidecar 只允许这些 System32 exe）。
    const sys32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
    const out = []
    for (const [name, exe] of [['记事本', 'notepad.exe'], ['计算器', 'calc.exe'], ['画图', 'mspaint.exe'], ['资源管理器', 'explorer.exe'], ['文件管理器', 'explorer.exe'], ['任务管理器', 'taskmgr.exe'], ['命令提示符', 'cmd.exe']]) {
      const p = join(sys32, exe)
      if (existsSync(p)) out.push({ name, path: p, builtin: true })
    }
    return out
  }
  function scanAppShortcutsSync() {
    const out = []
    const walk = (dir, depth) => {
      let entries
      try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
      for (const e of entries) {
        const p = join(dir, e.name)
        if (e.isDirectory()) { if (depth > 0) walk(p, depth - 1) }
        else if (/\.lnk$/i.test(e.name)) out.push({ name: e.name.replace(/\.lnk$/i, ''), path: p })
      }
    }
    for (const r of APP_ROOTS()) walk(r, 4)
    return out.concat(appBuiltins())
  }
  async function refreshAppIndex() {
    if (appIndexRefreshing) return
    appIndexRefreshing = true
    try {
      const out = []
      const walk = async (dir, depth) => {
        let entries
        try { entries = await readdirAsync(dir, { withFileTypes: true }) } catch { return }
        for (const e of entries) {
          const p = join(dir, e.name)
          if (e.isDirectory()) { if (depth > 0) await walk(p, depth - 1) }
          else if (/\.lnk$/i.test(e.name)) out.push({ name: e.name.replace(/\.lnk$/i, ''), path: p })
        }
      }
      for (const r of APP_ROOTS()) await walk(r, 4)
      const items = out.concat(appBuiltins())
      if (items.length) { appIndexItems = items; appIndexAt = Date.now() }
    } catch { /* keep old index */ } finally { appIndexRefreshing = false }
  }
  function scanAppShortcuts() {
    if (!appIndexItems.length) {
      appIndexItems = scanAppShortcutsSync()
      appIndexAt = Date.now()
      return appIndexItems
    }
    if (Date.now() - appIndexAt > 300000) void refreshAppIndex() // 异步刷新，本次继续用旧索引
    return appIndexItems
  }
  // “这条指令是否可能走本地即时路径”（用于让引擎在不必要时跳过抓屏/等帧）
  function instantAvailable(text) {
    if (buildInstantPlan(text)) return true
    const q = extractAppLaunchQuery(text)
    if (!q) return false
    try { return Boolean(pickAppShortcut(scanAppShortcuts(), q)) } catch { return false }
  }

  function pickModel() {
    let sel
    try { sel = ctx.get('agentDefaultModel')?.currentSelection?.() } catch {}
    const provider = config.provider || sel?.provider
    const model = config.model || sel?.model
    if (!provider || !model) throw new Error('没有可用模型：请先在 DSH 中选择默认模型')
    return { provider, model }
  }

  // 模型是否支持图片输入的缓存：每次决策都 resolveModelInfo 会多一次往返，缓存 60 秒。
  const modelInfoCache = new Map()
  async function canSeeModel(provider, model, signal) {
    const key = provider + '|' + model
    const hit = modelInfoCache.get(key)
    if (hit && Date.now() - hit.at < 60000) return hit.canSee
    try {
      const info = await ctx.llm.resolveModelInfo(provider, model, signal)
      const canSee = Array.isArray(info?.inputModalities) && info.inputModalities.includes('image')
      modelInfoCache.set(key, { at: Date.now(), canSee })
      return canSee
    } catch (err) {
      if (signal?.aborted) throw err
      return false
    }
  }

  /** 用 DSH Host 的 llm 服务流式生成 DSL 文本增量。 */
  async function* decide({ text, frame, history, round = 1, actions = [], note = '' }, { signal }) {
    const t0 = Date.now()
    // 本地即时指令：确定性的短命令直接用内置 DSL，不抓图、不调模型（零模型延迟）
    const instant = buildInstantPlan(text)
    if (instant) {
      pushEvent({ kind: 'metric', name: 'instant', ms: Date.now() - t0 })
      pushEvent({ kind: 'metric', name: 'ttft', ms: Date.now() - t0, instant: true })
      for (const line of instant.split('\n')) {
        if (signal.aborted) return
        yield line + '\n'
      }
      return
    }
    // 本地应用启动：只有本地快捷方式索引能确定匹配时才即时执行（“打开微信/记事本”这类常见命令不走模型）
    const appQuery = extractAppLaunchQuery(text)
    if (appQuery) {
      let app = null
      try { app = pickAppShortcut(scanAppShortcuts(), appQuery) } catch { app = null }
      if (app) {
        try {
          const b64 = Buffer.from(String(app.path), 'utf8').toString('base64url')
          const appName = String(app.name).replace(/[。.!！\s]+$/g, '')
          const plan = `launch ${b64}\nsay 已打开${appName}。\ndone`
          pushEvent({ kind: 'metric', name: 'instant', ms: Date.now() - t0 })
          pushEvent({ kind: 'metric', name: 'ttft', ms: Date.now() - t0, instant: true })
          for (const line of plan.split('\n')) {
            if (signal.aborted) return
            yield line + '\n'
          }
          return
        } catch { /* fall through to model */ }
      }
    }
    let { provider, model } = pickModel()
    let canSee = await canSeeModel(provider, model, signal)
    // 可选：配置 visionModel / visionProvider 指定一个支持图片输入的模型来看图。
    if (frame?.jpeg && !canSee && config.visionModel) {
      const vp = config.visionProvider || provider
      try {
        if (await canSeeModel(vp, config.visionModel, signal)) {
          provider = vp
          model = config.visionModel
          canSee = true
        }
      } catch { /* keep text-only */ }
    }
    const parts = []
    if (history.length) {
      parts.push('此前对话：')
      for (const h of history) parts.push(`用户：${h.text}\n助手：${h.reply || '(无)'}`)
    }
    if (round > 1 || (actions && actions.length)) {
      parts.push(`这是第 ${round} 轮观察（上一轮动作执行完之后重新抓的最新截图）。`)
      if (actions && actions.length) parts.push('已执行动作：' + actions.map((a) => JSON.stringify(a)).join('; '))
      if (note) parts.push(`上一轮 look 备注：${note}`)
      parts.push('请基于这张最新截图继续完成任务；全部完成才输出 done，需要再确认一轮就继续输出 look。')
    }
    let imagePart = null
    if (frame?.jpeg && canSee) {
      const attachments = (() => { try { return ctx.get?.('attachments') ?? ctx.attachments ?? null } catch { return null } })()
      if (attachments?.saveImage) {
        try {
          const bytes = Buffer.from(String(frame.jpeg), 'base64')
          const ref = await attachments.saveImage({ data: new Uint8Array(bytes), mediaType: 'image/jpeg', name: 'skydive-screen.jpg' })
          imagePart = { type: 'image', attachment: ref }
          parts.push(`附带当前整个桌面的截图（${ref.width}x${ref.height} px，就是这次决策的画面）。坐标用 0..1000 归一化，映射到整张截图（左上 0,0，右下 1000,1000）。`)
        } catch (err) {
          pushEvent({ kind: 'log', message: '截图送入模型失败: ' + clampModelError(err) })
        }
      } else {
        pushEvent({ kind: 'log', message: 'attachments 服务不可用，截图无法送入模型' })
      }
    }
    if (!imagePart) {
      parts.push(frame
        ? `当前桌面画面：${frame.width}x${frame.height} 像素，但本轮没有附带截图（只能依据用户描述操作；坐标仍用 0..1000 归一化）。`
        : '当前没有桌面画面可用。')
    }
    if (frame?.jpeg && !canSee) {
      pushEvent({ kind: 'log', message: `当前模型 ${provider}/${model} 不支持图片输入，未附截图` })
    }
    parts.push(`用户现在说：${text}`)
    parts.push('请直接从下一行动作开始输出。')
    const content = [{ type: 'text', text: parts.join('\n') }]
    if (imagePart) content.push(imagePart)
    const prepareMs = Date.now() - t0
    pushEvent({ kind: 'metric', name: 'prepare', ms: prepareMs, round })
    const stream = ctx.llm.stream({
      provider,
      model,
      reasoningEffort: config.reasoningEffort || 'off',
      system: SYSTEM_PROMPT,
      messages: [{ role: 'user', content }],
      signal,
    })
    let firstDelta = true
    for await (const chunk of stream) {
      if (signal.aborted) return
      if (chunk.type === 'text-delta') {
        if (firstDelta) {
          firstDelta = false
          pushEvent({ kind: 'metric', name: 'ttft', ms: Date.now() - t0, prepareMs, round })
        }
        yield chunk.text
      }
      else if (chunk.type === 'reasoning-delta') continue
      else if (chunk.type === 'finish') {
        const kind = chunk.reason?.kind
        if (kind === 'error' || kind === 'aborted') {
          const msg = chunk.reason?.failure?.message || (kind === 'aborted' ? 'aborted' : '模型调用失败')
          if (kind === 'aborted') return
          throw new Error(msg)
        }
      }
    }
  }

  const actuator = {
    async execute(action, { signal } = {}) {
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
      const t0 = Date.now()
      try {
        const reply = await bridge.request('action', { action }, { timeoutMs: 15000 })
        return reply
      } finally {
        pushEvent({ kind: 'metric', name: 'act', action: action?.kind, ms: Date.now() - t0 })
      }
    },
  }

  /** 完成自审（双脑的 reflector 侧）：low-think 模型看动作后的新截图 + 动作记录，判断是否真的完成；
   * 只有明确漏步才返回后续 DSL。返回 OK/空 表示通过。 */
  async function reflectRun({ text, reply, actions, frame }, { signal }) {
    let { provider, model } = pickModel()
    let canSee = false
    try {
      const info = await ctx.llm.resolveModelInfo(provider, model, signal)
      canSee = Array.isArray(info?.inputModalities) && info.inputModalities.includes('image')
    } catch { canSee = false }
    if (frame?.jpeg && !canSee && config.visionModel) {
      const vp = config.visionProvider || provider
      try {
        const vinfo = await ctx.llm.resolveModelInfo(vp, config.visionModel, signal)
        if (Array.isArray(vinfo?.inputModalities) && vinfo.inputModalities.includes('image')) {
          provider = vp; model = config.visionModel; canSee = true
        }
      } catch { /* keep text-only */ }
    }
    const parts = [
      `用户目标：${text}`,
      `已执行动作：${actions.length ? actions.map((a) => JSON.stringify(a)).join('; ') : '(无)'}`,
      `助手最后回复：${reply || '(无)'}`,
      frame?.jpeg ? '附带动作执行后的最新桌面截图。' : '没有可用截图，只能依据动作与回复判断。',
      '判断：如果目标已经完成，只输出 OK（不要输出 done）。只有在截图/动作记录明确显示还缺少关键步骤时，才输出后续 DSL 动作（最多 3 行，以 done 结束）；格式示例：click 512 500、move 100 200、type 你好、key ctrl+s。坐标必须是 0..1000 的归一化整数；不要输出 x=、y=、button=、count=、JSON、markdown、代码块或任何解释。不要重复已完成动作。',
    ]
    let imagePart = null
    if (frame?.jpeg && canSee) {
      const attachments = (() => { try { return ctx.get?.('attachments') ?? ctx.attachments ?? null } catch { return null } })()
      if (attachments?.saveImage) {
        try {
          const bytes = Buffer.from(String(frame.jpeg), 'base64')
          const ref = await attachments.saveImage({ data: new Uint8Array(bytes), mediaType: 'image/jpeg', name: 'skydive-reflect.jpg' })
          imagePart = { type: 'image', attachment: ref }
        } catch (err) { pushEvent({ kind: 'log', message: '自审截图送入失败: ' + clampModelError(err) }) }
      }
    }
    const content = [{ type: 'text', text: parts.join('\n') }]
    if (imagePart) content.push(imagePart)
    const stream = ctx.llm.stream({
      provider,
      model,
      reasoningEffort: config.reflectReasoningEffort || 'low',
      system: '你是 Skydive Flow 的完成自审员。通过时只输出 OK；需要修正时只输出后续 DSL 动作行（如 click 512 500），坐标 0..1000 归一化；不要解释。',
      messages: [{ role: 'user', content }],
      signal,
    })
    let out = ''
    for await (const chunk of stream) {
      if (signal.aborted) break
      if (chunk.type === 'text-delta') out += chunk.text
      else if (chunk.type === 'finish') {
        const k = chunk.reason?.kind
        if (k === 'aborted') break
        if (k === 'error') throw new Error(chunk.reason?.failure?.message || '自审模型调用失败')
      }
    }
    return out
  }

  async function frameProvider() {
    if (latestStreamFrame && Date.now() - latestStreamFrame.ts < 1500) return latestStreamFrame
    if (!bridge.running && !sidecarAvailable()) throw new Error('桌面伴侣未安装')
    const reply = await bridge.request('capture_frame', {}, { timeoutMs: 8000 })
    const frame = { jpeg: reply.jpeg, width: reply.w, height: reply.h, ts: reply.ts || Date.now() }
    latestStreamFrame = frame
    return frame
  }

  // ---------------- 本地安全门禁：点击/回车前的 UIA 目标探测 ----------------
  // 目标名称命中高危词（删除/支付/发送…）→ 引擎强制弹出一次用户确认，用户允许后动作才带 safetyApproved 标记执行。
  // 探测失败（UIA 读不到、sidecar 不在）时放行，不因探测失败卡住普通操作。
  function comboList(combo) {
    if (Array.isArray(combo)) return combo.map((c) => String(c).toLowerCase())
    return String(combo || '').toLowerCase().split('+').map((s) => s.trim()).filter(Boolean)
  }
  async function safetyGuard(action) {
    if (config.safetyGate === false) return null
    if (!bridge.running || !sidecarAvailable()) return null
    if (action.kind === 'click') {
      const reply = await bridge.request('probe', { x: action.x, y: action.y }, { timeoutMs: 2500 })
      const target = (reply && reply.target) || {}
      const name = String(target.name || '').replace(/\s+/g, ' ').trim()
      const hit = assessRisk(name)
      if (!hit) return null
      return {
        risky: true,
        label: hit,
        target: name.slice(0, 60),
        text: `安全确认：即将点击「${name.slice(0, 60)}」，看起来像高危操作（命中“${hit}”）。允许执行吗？`,
      }
    }
    if (action.kind === 'key') {
      const combo = comboList(action.combo)
      if (combo.length !== 1 || !['enter', 'return', 'space'].includes(combo[0])) return null
      let target = {}
      try {
        const reply = await bridge.request('probe', { focus: true }, { timeoutMs: 1800 })
        target = (reply && reply.target) || {}
      } catch { /* UIA 探测失败不阻塞，下面还有按动作序列的兜底判断 */ }
      const name = String(target.name || '').replace(/\s+/g, ' ').trim()
      const type = String(target.controlType || '')
      const hit = assessRisk(name)
      const chatInput = /Edit|Document/i.test(type) && looksLikeMessageInput(name)
      if (hit || chatInput) {
        const label = hit || '发送消息'
        const shown = name.slice(0, 60) || type || '当前控件'
        return {
          risky: true,
          label,
          target: name.slice(0, 60),
          text: chatInput && !hit
            ? `安全确认：焦点在「${shown}」，按 ${combo[0]} 可能会发送消息。允许执行吗？`
            : `安全确认：焦点在「${shown}」，按 ${combo[0]} 可能会触发“${hit}”。允许执行吗？`,
        }
      }
      // 兜底（不依赖 UIA，Chromium/Electron 网页内容也可用）：刚输入过非空文字，紧接着按回车 → 很可能是在发送/提交。
      if (combo[0] === 'enter' || combo[0] === 'return') {
        const prev = engine && Array.isArray(engine.actions) ? engine.actions.slice(-2) : []
        const last = prev.length ? prev[prev.length - 1] : null
        const typed = last && last.kind === 'type' ? String(last.text || '').trim() : ''
        if (typed) {
          return {
            risky: true,
            label: '提交已输入内容',
            target: typed.slice(0, 40),
            text: `安全确认：刚输入了「${typed.slice(0, 40)}」，按回车可能会发送/提交。允许执行吗？`,
          }
        }
      }
      return null
    }
    return null
  }

  let engine
  try {
    engine = new SkydiveFlow({
      decide,
      actuator,
      reflect: config.reflect === true ? reflectRun : null,
      guard: safetyGuard,
      instantHint: instantAvailable,
      frameProvider: sidecarAvailable() ? frameProvider : null,
      config: {
        partialStableMs: 300,
        partialCommitMinIntervalMs: Number(config.partialCommitMinIntervalMs ?? 700),
        minPartialChars: 4,
        earlyMinChars: Number(config.earlyMinChars ?? 10),
        earlyActionPattern: config.earlyActionPattern ?? '移动|移到|打开|点击|双击|输入|按下|滚动|切到|切换|拖|右键|关闭|启动|搜索|最大化|最小化|move|click|open|type|scroll|press',
        confirmTimeoutMs: 120000,
        reflectTimeoutMs: Number(config.reflectTimeoutMs ?? 4000),
        maxVisualSteps: Number(config.maxVisualSteps ?? 4),
        maxActionsPerRun: Number(config.maxActionsPerRun ?? 80),
      },
    })
  } catch (err) {
    log('engine init failed:', clampModelError(err))
    throw err
  }

  // 预热本地应用索引（后台异步；大约 0.5 秒后开始，不阻塞插件加载）
  try { setTimeout(() => { void refreshAppIndex() }, 500) } catch { /* ignore */ }

  const sendUi = (patch) => {
    if (bridge.running) bridge.send({ cmd: 'ui', ...patch })
  }

  // “只说不做却声称完成”校验：明确的动作请求若没执行任何实际桌面动作（只有 say/overlay 不算），
  // 而回复声称已完成 → 先自动纠偏重试一次（提示它直接执行）；纠偏后仍只说不做 → 把回复改成实话并覆盖错误播报。
  let lastClaimRetry = { goal: '', at: 0 }
  const EFFECTIVE_ACTION_KINDS = new Set(['click', 'move', 'type', 'key', 'scroll', 'window', 'launch', 'drag'])
  function enforceHonestCompletion(ev) {
    if (ev.cancelled || ev.early) return
    const acted = (engine.actions || []).some((a) => EFFECTIVE_ACTION_KINDS.has(a.kind))
    if (acted) { lastClaimRetry = { goal: '', at: 0 }; return }
    const goal = String(engine.goal || '')
    if (!looksLikeActionRequest(goal)) return
    if (!looksLikeCompletionClaim(ev.text)) return
    pushEvent({ kind: 'claim_blocked', text: String(ev.text || '').slice(0, 200) })
    const isRetryRun = goal.includes('[系统校验]')
    if (isRetryRun || (lastClaimRetry.goal === goal && Date.now() - lastClaimRetry.at < 20000)) {
      // 纠偏后仍只说不做：不能让它继续“报喜”
      lastClaimRetry = { goal: '', at: 0 }
      const honest = '我没有实际执行任何桌面操作（没有点击/输入/窗口动作），所以不能声称已经完成。'
      engine.reply = honest
      sendUi({ reply: honest, text: honest })
      if (config.tts !== false && bridge.running) bridge.send({ cmd: 'speak', text: '更正：我没能执行操作，刚才说的已完成不算数。' })
      pushEvent({ kind: 'claim_corrected', text: honest })
      return
    }
    lastClaimRetry = { goal, at: Date.now() }
    const note = `\n[系统校验] 你上一次只回复了「${String(ev.text || '').slice(0, 120)}」，但没有执行任何实际桌面动作。用户是在要求你操作电脑：请现在直接输出实际动作（click/type/key/scroll/window/launch 等）把事情做成，不要只讲解、不要只声称完成；如果确实做不到，请如实说明原因。`
    pushEvent({ kind: 'claim_retry', text: '只说不做 → 自动纠偏重试一次' })
    setTimeout(() => {
      try { if (!disposed && engine.state === 'idle') void engine.submitText(goal + note).catch(() => {}) } catch { /* ignore */ }
    }, 250)
  }

  engine.on((ev) => {
    if (disposed) return
    pushEvent(ev)
    switch (ev.kind) {
      case 'done':
        enforceHonestCompletion(ev)
        break
      case 'state':
        sendUi({ state: ev.state })
        if (bridge.running) {
          bridge.send({ cmd: 'stream_frames', on: ev.state === 'deciding' || ev.state === 'acting', fps: 1 })
        }
        break
      case 'final':
        sendUi({ text: ev.text })
        if (bridge.running) bridge.send({ cmd: 'speak_stop' })
        break
      case 'partial_commit': sendUi({ text: ev.text, partial: true }); break
      case 'reply':
        sendUi({ reply: ev.text })
        if (config.tts !== false && bridge.running && ev.text) bridge.send({ cmd: 'speak', text: ev.text })
        break
      case 'confirm':
        sendUi({ state: 'confirming', text: ev.text })
        if (config.tts !== false && bridge.running && ev.text) {
          // 确认提示会被朗读，而朗读期间麦克风是静音的：控制朗读长度，并在用户回答后立刻停播
          let spoken = String(ev.text)
          if (spoken.length > 40) spoken = spoken.slice(0, 38) + '……'
          if (!/允许|拒绝|确认/.test(spoken)) spoken += ' 请说允许或拒绝。'
          bridge.send({ cmd: 'speak', text: spoken })
        }
        break
      case 'reflect_start':
        sendUi({ state: 'reflecting' })
        break
      case 'paused':
        sendUi({ state: 'paused' })
        if (bridge.running) bridge.send({ cmd: 'speak_stop' })
        break
      case 'stopped':
        sendUi({ state: 'idle' })
        if (bridge.running) bridge.send({ cmd: 'speak_stop' })
        break
      case 'error': sendUi({ state: 'idle', reply: '出错：' + ev.message }); break
      default: break
    }
    log('event', ev.kind, ev.state || ev.text || ev.message || '')
  })

  // ---------------- sidecar 消息处理 ----------------
  const stt = () => { try { return ctx.get?.('speechToText') ?? null } catch { return null } }
  function speechLanguage(service, providerId) {
    if (config.language) return config.language
    try {
      const snap = service.snapshot?.()
      const fromSnap = snap?.selection?.language
      if (fromSnap && fromSnap !== 'auto') return fromSnap
      // 中文为主的用户：本地 SenseVoice 支持语言提示，而 auto 容易把短句/中英混说识别歪；未显式配置时给它 zh。
      if (providerId === 'sensevoice-local') return 'zh'
      if (fromSnap) return fromSnap
      const provider = service.listProviders?.()?.[0]
      return provider?.languages?.[0]
    } catch { return undefined }
  }
  // 可选的转写 provider（设置 asrProvider，例如 sensevoice-local）：失败/不可用时回退 DSH 当前选择，60 秒内不再重试首选。
  // language 不对（某个 provider 不认）时自动降级为 auto。
  async function transcribeWavToText(service, b64, signal) {
    const wav = Buffer.from(String(b64 || ''), 'base64')
    const audio = new Uint8Array(wav)
    const preferred = Date.now() < asrPrefDisabledUntil ? '' : String(config.asrProvider || '').trim()
    const lang = speechLanguage(service, preferred)
    const buildReq = (providerId, language) => {
      const r = { audio }
      if (language) r.language = language
      if (providerId) r.providerId = providerId
      return r
    }
    const resolveSafe = (providerId, language) => {
      try { return service.resolve(buildReq(providerId, language)) }
      catch (err) {
        if (language && language !== 'auto') return service.resolve(buildReq(providerId, 'auto'))
        throw err
      }
    }
    const spec = resolveSafe(preferred, lang)
    try {
      const t = await service.transcribe(spec, signal || new AbortController().signal)
      return String(t?.text ?? '').trim()
    } catch (err) {
      if (!preferred || signal?.aborted) throw err
      asrPrefDisabledUntil = Date.now() + 60000
      pushEvent({ kind: 'log', message: `转写 provider「${preferred}」失败，60 秒内回退 DSH 默认：` + clampModelError(err) })
      const t = await service.transcribe(resolveSafe('', lang), signal || new AbortController().signal)
      return String(t?.text ?? '').trim()
    }
  }
  /** 语音“停止/取消”口令：停止任务、停止播报，并**关闭持续聆听**回到「待命」。
   *  这样下次点黑窗/F9 就是干净的“开始聆听”，不会再出现“刚才其实还在听，点一下反而关掉/点了没反应”的错位。 */
  function voiceStop(reason = 'voice') {
    engine.stop(reason)
    if (bridge.running) {
      bridge.send({ cmd: 'speak_stop' })
      bridge.send({ cmd: 'listen', on: false })
      bridge.send({ cmd: 'overlay_clear' })
    }
    listenOn = false
    sendUi({ state: 'idle' })
    pushEvent({ kind: 'voice_stop', reason })
  }

  // 流式 partial：sidecar 每约 400ms 发来当前句段快照；最新结果的转写驱动引擎提前决策。
  function queuePartialTranscription(msg) {
    if (config.partialAsr === false) return
    const utt = Number(msg.utt ?? 0)
    const ms = Number(msg.ms ?? 0)
    if (utt <= lastFinalUtt) return
    if (utt === lastPartialUtt && ms < lastQueuedPartialMs) return
    if (utt !== lastPartialUtt) { lastPartialUtt = utt; lastQueuedPartialMs = -1 }
    lastQueuedPartialMs = ms
    pendingPartial = { wav: msg.wav, utt, ms: msg.ms }
    void pumpPartialTranscription()
  }
  async function pumpPartialTranscription() {
    if (partialInFlight || !pendingPartial) return
    partialInFlight = true
    const job = pendingPartial
    pendingPartial = null
    const ac = new AbortController()
    partialAbort = ac
    try {
      if (job.utt <= lastFinalUtt) return
      const service = stt()
      if (!service) return
      const t0 = Date.now()
      const text = await transcribeWavToText(service, job.wav, ac.signal)
      const tookMs = Date.now() - t0
      if (!text || job.utt <= lastFinalUtt) return
      pushEvent({ kind: 'partial', text, utt: job.utt, ms: job.ms, tookMs })
      lastPartial = { utt: job.utt, text, at: Date.now(), ms: job.ms }
      // partial 阶段的打断/确认：短口令不必等整句 final（快半个静音窗口）
      const plain = text.replace(/[\s。.!！,，、]/g, '')
      if (isStopCommand(plain)) {
        consumedControlUtt = Math.max(consumedControlUtt, job.utt)
        voiceStop('voice')
        return
      }
      if (engine.state === 'paused') {
        if (/^(继续|恢复|继续任务|接着做|resume)$/i.test(plain)) {
          consumedControlUtt = Math.max(consumedControlUtt, job.utt)
          engine.resume()
          pushEvent({ kind: 'resume', via: 'voice_partial' })
          return
        }
        return
      }
      if (engine.state === 'confirming') {
        const reply = classifyConfirmReply(plain)
        if (reply !== 'other') {
          consumedControlUtt = Math.max(consumedControlUtt, job.utt)
          engine.approve(reply === 'allow')
          if (bridge.running) bridge.send({ cmd: 'speak_stop' })
          pushEvent({ kind: 'confirm_answer', approve: reply === 'allow', via: 'voice_partial' })
          return
        }
        return
      }
      // 可选唤醒词：配置了 wakeWord 时，新指令必须以它开头；环境里别人的说话/视频声音不会被执行（停止/确认口令不受限）
      const cmdText = stripWakeWord(text, config.wakeWord)
      if (cmdText === null) return
      if (cmdText) engine.pushPartial(cmdText)
    } catch (err) {
      if (ac.signal.aborted) return // 被 final 抢先：丢掉过期的 partial 结果
      if (!partialDiagLogged) {
        partialDiagLogged = true
        pushEvent({ kind: 'log', message: '流式转写失败（后续只记日志）: ' + clampModelError(err) })
      }
    } finally {
      if (partialAbort === ac) partialAbort = null
      partialInFlight = false
      if (pendingPartial) void pumpPartialTranscription()
    }
  }
  async function transcribeAndSubmit(b64, utt, audioMs = 0) {
    try {
      const service = stt()
      if (!service) { pushEvent({ kind: 'error', message: 'DSH 语音识别服务不可用（请启用官方语音输入）' }); return }
      const t0 = Date.now()
      const uidEarly = Number(utt ?? 0) || 0
      let text = await transcribeWavToText(service, b64)
      let retried = false
      // 整句识别为空但确实说了话（≥400ms）：稍等重试一次；仍为空时用同一句最新 partial 兜底（不再静默丢掉）
      if (!text && audioMs >= 400 && !(uidEarly > 0 && uidEarly <= consumedControlUtt)) {
        retried = true
        await new Promise((resolve) => setTimeout(resolve, 150))
        text = await transcribeWavToText(service, b64)
        if (!text) {
          const lp = lastPartial
          if (lp && lp.utt === uidEarly && lp.text && Date.now() - lp.at < 15000) {
            pushEvent({ kind: 'asr_partial_fallback', text: lp.text, utt: uidEarly })
            text = lp.text
          }
        }
      }
      const tookMs = Date.now() - t0
      if (!text) { pushEvent({ kind: 'asr_empty', tookMs, retried }); return }
      pushEvent({ kind: 'transcript', text, final: true, tookMs, ...(retried ? { retried: true } : {}) })
      // 同一句语音（同一 utt）的 partial 已经被当成控制口令（停止/允许/拒绝/继续）处理过：
      // 它的 final 绝不能再送进模型，否则会多出一轮模型+播报（用户看到“说了停止，它又回了句已停止”，下一句被播报静音吞掉）。
      const uid = Number(utt ?? 0) || 0
      if (uid > 0 && uid <= consumedControlUtt) {
        pushEvent({ kind: 'final_ignored', text, utt: uid, reason: 'control_already_handled' })
        return
      }
      // 语音控制层：任何状态下的“停止/取消”口令（容忍重复与语气词：“停止，停。”“停一下”…），不进入模型决策。
      if (isStopCommand(text)) {
        consumedControlUtt = Math.max(consumedControlUtt, uid)
        voiceStop('voice')
        return
      }
      if (engine.state === 'paused') {
        if (/^(继续|恢复|继续任务|接着做|resume)[。.!！\s]*$/i.test(text)) {
          consumedControlUtt = Math.max(consumedControlUtt, uid)
          engine.resume()
          pushEvent({ kind: 'resume', via: 'voice_final' })
          return
        }
        // 其他话按新任务处理（engine.pushFinal 会清除 paused）
      }
      if (engine.state === 'confirming') {
        const reply = classifyConfirmReply(text)
        if (reply !== 'other') {
          consumedControlUtt = Math.max(consumedControlUtt, uid)
          engine.approve(reply === 'allow')
          if (bridge.running) bridge.send({ cmd: 'speak_stop' })
          pushEvent({ kind: 'confirm_answer', approve: reply === 'allow', via: 'voice_final' })
          return
        }
        // 不是“允许/拒绝”，而是另一条指令/更正：放弃待确认的旧任务，立刻作为新指令执行（不再被动等到 120 秒超时）
        // 配置了唤醒词时，必须是带唤醒词的新指令才能取代确认；环境人声不会。
        const cmdText = stripWakeWord(text, config.wakeWord)
        if (cmdText === null) { pushEvent({ kind: 'wake_ignored', text }); return }
        if (!cmdText) return
        pushEvent({ kind: 'confirm_superseded', text: cmdText })
        engine.stop('superseded')
        if (bridge.running) bridge.send({ cmd: 'speak_stop' })
        sendUi({ text: cmdText, state: 'deciding' })
        void engine.pushFinal(cmdText).catch(() => {})
        return
      }
      // 可选唤醒词门控：只有以 wakeWord 开头的新指令才会执行（停止、允许/拒绝、继续等控制口令在上面已处理）
      const cmdText = stripWakeWord(text, config.wakeWord)
      if (cmdText === null) { pushEvent({ kind: 'wake_ignored', text }); return }
      if (!cmdText) return
      sendUi({ text: cmdText, state: 'deciding' })
      void engine.pushFinal(cmdText).catch(() => {})
    } catch (err) {
      pushEvent({ kind: 'error', message: '语音识别失败：' + clampModelError(err) })
    }
  }

  bridge.on('message', (msg) => {
    if (!msg || typeof msg !== 'object') return
    switch (msg.type) {
      case 'hello':
        log('sidecar ready', JSON.stringify(msg.screen || {}))
        pushEvent({ kind: 'sidecar_ready', screen: msg.screen || null })
        try { bridge.send({ cmd: 'barge_in', on: config.bargeIn !== false }) } catch { /* ignore */ }
        try { bridge.send({ cmd: 'floating_bar', on: config.floatingBar !== false }) } catch { /* ignore */ }
        try { bridge.send({ cmd: 'protected_apps', apps: String(config.protectedApps || '') }) } catch { /* ignore */ }
        break
      case 'audio':
        lastFinalUtt = Math.max(lastFinalUtt, Number(msg.utt ?? 0) || 0)
        pendingPartial = null
        if (partialAbort) { try { partialAbort.abort() } catch { /* ignore */ } } // final 的转写优先，别和过期的 partial 抢识别服务
        pushEvent({ kind: 'audio', utt: lastFinalUtt, ms: Number(msg.ms ?? 0) || 0 })
        void transcribeAndSubmit(msg.wav, lastFinalUtt, Number(msg.ms ?? 0) || 0)
        break
      case 'audio_partial':
        queuePartialTranscription(msg)
        break
      case 'frame':
        if (msg.jpeg) {
          streamFrameCount++
          latestStreamFrame = { jpeg: msg.jpeg, width: msg.w, height: msg.h, ts: msg.ts || Date.now() }
        }
        break
      case 'hotkey':
        if (msg.name === 'stop') engine.stop('hotkey')
        else if (msg.name === 'confirm') {
          const approve = Boolean(msg.approve)
          pushEvent({ kind: 'confirm_answer', approve, via: 'overlay' })
          engine.approve(approve)
          if (bridge.running) bridge.send({ cmd: 'speak_stop' })
        }
        else if (msg.name === 'takeover') engine.pause('takeover')
        else if (msg.name === 'talk_down') sendUi({ state: 'listening' })
        else if (msg.name === 'talk_up') sendUi({ state: listenOn ? 'listening' : engine.state })
        else if (msg.name === 'click_toggle') {
          listenOn = Boolean(msg.on)
          sendUi({ state: listenOn ? 'listening' : engine.state })
        }
        pushEvent({ kind: 'hotkey', name: msg.name, on: msg.on })
        break
      case 'log':
        log('sidecar:', String(msg.message || '').slice(0, 300))
        pushEvent({ kind: 'sidecar_log', message: String(msg.message || '').slice(0, 300) })
        break
      case 'error':
        pushEvent({ kind: 'error', message: '桌面伴侣：' + String(msg.message || '') })
        break
      case 'tts':
        pushEvent({ kind: 'tts', state: String(msg.state || '') })
        break
      default:
        break
    }
  })
  bridge.on('exit', (code) => { pushEvent({ kind: 'sidecar_exit', code }); listenOn = false; sendUi({ state: engine.state }) })

  if (sidecarAvailable()) {
    bridge.start()
  } else {
    log(`sidecar not found at ${exePath}; running without native overlay`)
  }

  // ---------------- 设置（工具与 Client 面板共用） ----------------
  function effectiveSettings() {
    const cur = {}
    for (const k of SETTINGS_KEYS) {
      if (['maxVisualSteps', 'earlyMinChars', 'earlyActionPattern', 'reflectTimeoutMs', 'partialCommitMinIntervalMs', 'maxActionsPerRun'].includes(k)) cur[k] = engine.config[k]
      else if (k === 'reflect') cur[k] = config.reflect === true
      else if (k === 'tts') cur[k] = config.tts !== false
      else if (k === 'partialAsr') cur[k] = config.partialAsr !== false
      else if (k === 'safetyGate') cur[k] = config.safetyGate !== false
      else if (k === 'bargeIn') cur[k] = config.bargeIn !== false
      else if (k === 'floatingBar') cur[k] = config.floatingBar !== false
      else if (config[k] !== undefined) cur[k] = config[k]
    }
    return cur
  }
  function persistSettings(patch) {
    const applied = {}
    for (const [k, raw] of Object.entries(patch && typeof patch === 'object' ? patch : {})) {
      if (!SETTINGS_KEYS.includes(k)) continue
      let val = raw
      if (['reflectTimeoutMs', 'maxVisualSteps', 'earlyMinChars', 'maxActionsPerRun', 'partialCommitMinIntervalMs'].includes(k)) val = Number(raw)
      // 布尔键容忍 "false"/0 这类传参，避免字符串 "false" 被 Boolean() 当成 true
      if (['tts', 'partialAsr', 'reflect', 'safetyGate', 'bargeIn', 'floatingBar'].includes(k)) val = !(raw === false || raw === 0 || raw === 'false' || raw === '0' || raw === '')
      if (typeof val === 'number' && !Number.isFinite(val)) continue
      if (typeof val === 'string' && val.length > 400) continue
      applied[k] = val
    }
    Object.assign(config, applied)
    if ('maxVisualSteps' in applied) {
      applied.maxVisualSteps = Math.min(8, Math.max(1, Math.round(Number(config.maxVisualSteps) || 1)))
      config.maxVisualSteps = applied.maxVisualSteps
      engine.config.maxVisualSteps = applied.maxVisualSteps
    }
    if ('earlyMinChars' in applied) {
      applied.earlyMinChars = Math.min(30, Math.max(4, Math.round(Number(config.earlyMinChars) || 4)))
      config.earlyMinChars = applied.earlyMinChars
      engine.config.earlyMinChars = applied.earlyMinChars
    }
    if ('earlyActionPattern' in applied) engine.config.earlyActionPattern = String(config.earlyActionPattern || '')
    if ('reflectTimeoutMs' in applied) engine.config.reflectTimeoutMs = Math.max(0, Number(config.reflectTimeoutMs) || 0)
    if ('partialCommitMinIntervalMs' in applied) engine.config.partialCommitMinIntervalMs = Math.max(0, Number(config.partialCommitMinIntervalMs) || 0)
    if ('maxActionsPerRun' in applied) engine.config.maxActionsPerRun = Math.max(1, Number(config.maxActionsPerRun) || 80)
    if ('reflect' in applied) engine._reflectFn = config.reflect === true ? reflectRun : null
    if ('bargeIn' in applied && bridge.running) bridge.send({ cmd: 'barge_in', on: config.bargeIn !== false })
    if ('floatingBar' in applied && bridge.running) bridge.send({ cmd: 'floating_bar', on: config.floatingBar !== false })
    if ('protectedApps' in applied && bridge.running) bridge.send({ cmd: 'protected_apps', apps: String(config.protectedApps || '') })
    savedSettings = { ...savedSettings, ...applied }
    try {
      mkdirSync(settingsDir, { recursive: true })
      writeFileSync(settingsFile, JSON.stringify(savedSettings, null, 2), 'utf8')
    } catch (err) {
      return { ok: false, applied, note: '设置已应用到当前运行，但写文件失败：' + clampModelError(err) }
    }
    const desc = Object.keys(applied).map((k) => `${k}=${JSON.stringify(applied[k])}`).join(', ')
    return { ok: true, applied, note: '已更新并保存设置：' + (desc || '(没有可识别的键)') }
  }

  // ---------------- Agent 工具（可从任意 DSH 对话触发） ----------------
  const toolOut = {
    schema: {
      type: 'object',
      properties: { ok: { type: 'boolean' }, note: { type: 'string' } },
      required: ['ok', 'note'],
    },
    render: (_args, value) => [{ type: 'text', text: String(value?.note ?? '') }],
  }
  const tools = (() => { try { return ctx.get?.('tools') ?? ctx.tools } catch { return undefined } })()
  if (tools && typeof tools.register === 'function') {
    const registerTool = (spec) => {
      try {
        const d = tools.register(spec)
        return typeof d === 'function' ? d : () => { try { d?.dispose?.() } catch {} }
      } catch (err) {
        log('register tool failed:', spec.name, clampModelError(err))
        return () => {}
      }
    }
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => registerTool({
        name: 'skydive_flow_run',
        description: '用 Skydive Flow 执行一条桌面指令：DSH Host 流式调用模型（thinking off），把输出按行解析成桌面微动作（click/move/type/key/scroll/say/confirm/done），边输出边经原生伴侣执行；可随时转向/急停。',
        parameters: {
          type: 'object',
          properties: {
            text: { type: 'string', description: '要执行的桌面指令' },
            wait: { type: 'boolean', description: '是否等待任务结束（默认 true，最多等 25 秒后返回当前状态）' },
          },
          required: ['text'],
        },
        output: toolOut,
        async execute(args = {}) {
          const text = String(args.text ?? '').trim()
          if (!text) return { ok: false, note: 'text 不能为空' }
          const p = engine.submitText(text)
          if (args.wait !== false) {
            let timer
            await Promise.race([p.catch(() => {}), new Promise((r) => { timer = setTimeout(r, 25000) })])
            clearTimeout(timer)
          } else { void p.catch(() => {}) }
          const s = snapshot()
          const lines = [
            `Skydive Flow 状态：${s.state}${s.pendingConfirm ? `（待确认：${s.pendingConfirm}）` : ''}`,
            s.reply ? `回复：${s.reply}` : '',
            s.goal ? `目标：${s.goal.split('\n').join(' / ')}` : '',
            `动作：${s.actions.length ? s.actions.map((a) => a.kind + (a.x != null ? `(${Math.round(a.x)},${Math.round(a.y)})` : '')).join(' → ') : '(无)'}`,
            s.error ? `错误：${s.error}` : '',
          ].filter(Boolean)
          return { ok: !s.error, note: lines.join('\n') }
        },
      }), 'skydive-flow tool run')
      ctx.effect(() => registerTool({
        name: 'skydive_flow_status',
        description: '查看 Skydive Flow 当前状态：state、目标、回复、最近动作、待确认项、错误与 sidecar 运行情况。',
        parameters: { type: 'object', properties: {} },
        output: toolOut,
        async execute() {
          const s = snapshot()
          const L = s.latency
          const latLine = L ? `最近时延：${L.trigger}${L.source === 'instant' ? '（本地即时，无模型）' : ''} · 首 token ${L.ttftMs ?? '—'}ms${L.prepareMs != null ? `（准备 ${L.prepareMs}ms）` : ''} · 首动作 ${L.firstActionMs != null ? L.firstActionMs + 'ms' : '—'} · 完成 ${L.doneMs != null ? L.doneMs + 'ms' : '（进行中）'}` : ''
          const lines = [
            `状态：${s.state}${s.pendingConfirm ? `（待确认：${s.pendingConfirm}）` : ''}`,
            s.goal ? `目标：${s.goal.split('\n').join(' / ')}` : '',
            s.reply ? `回复：${s.reply}` : '',
            `动作：${s.actions.length ? s.actions.map((a) => a.kind + (a.x != null ? `(${Math.round(a.x)},${Math.round(a.y)})` : '')).join(' → ') : '(无)'}`,
            `sidecar：${s.sidecar.running ? '运行中' : s.sidecar.available ? '未启动' : '缺失'} · listening=${s.listening}`,
            `帧流：已缓存 ${s.frames?.streamed ?? 0} 帧${s.frames?.lastTs ? `（最近帧龄 ${Date.now() - s.frames.lastTs}ms）` : ''}`,
            latLine,
            s.error ? `错误：${s.error}` : '',
          ].filter(Boolean)
          return { ok: !s.error, note: lines.join('\n') }
        },
      }), 'skydive-flow tool status')
      ctx.effect(() => registerTool({
        name: 'skydive_flow_events',
        description: '查看 Skydive Flow 最近事件流（带毫秒时间戳）：partial 转写、提前/最终提交、状态变化、动作等，用于核对“边说边做”的时序。',
        parameters: {
          type: 'object',
          properties: { limit: { type: 'number', description: '最近多少条（默认 30，最大 120）' } },
        },
        output: toolOut,
        async execute(args = {}) {
          const n = Math.min(Math.max(Number(args.limit) || 30, 1), 120)
          const lines = eventsBuf.slice(-n).map((e) => {
            const t = new Date(e.ts).toISOString().slice(11, 23)
            if (e.kind === 'metric') {
              if (e.name === 'act') return `${t} metric act ${e.action || ''} ${e.ms}ms`.trim()
              return `${t} metric ${e.name} ${e.ms}ms${e.instant ? ' (instant)' : ''}${e.prepareMs != null ? ` prepare=${e.prepareMs}ms` : ''}${e.round ? ` round=${e.round}` : ''}`
            }
            const parts = [t, e.kind]
            if (e.state) parts.push(e.state)
            if (e.text) parts.push(String(e.text).replace(/\s+/g, ' ').slice(0, 70))
            if (e.message) parts.push(String(e.message).replace(/\s+/g, ' ').slice(0, 90))
            if (e.action) parts.push(`${e.action.kind}(${Math.round(e.action.x ?? 0)},${Math.round(e.action.y ?? 0)})`)
            if (e.name) parts.push(String(e.name))
            if (e.name === 'click_toggle' && e.on != null) parts.push(e.on ? 'on' : 'off')
            if (e.reason) parts.push(String(e.reason))
            if (e.tookMs != null) parts.push(`asr=${e.tookMs}ms`)
            if (e.approve != null) parts.push(e.approve ? 'allow' : 'deny')
            if (e.kind === 'audio' && e.ms != null) parts.push(`${e.ms}ms`)
            return parts.join(' ')
          })
          return { ok: true, note: lines.join('\n') || '(无事件)' }
        },
      }), 'skydive-flow tool events')
      ctx.effect(() => registerTool({
        name: 'skydive_flow_diag',
        description: '诊断 Skydive Flow 的原生 sidecar：热键是否注册成功、麦克风是否已打开/收到帧/音量(RMS)/已切句数、TTS 状态等。',
        parameters: { type: 'object', properties: {} },
        output: toolOut,
        async execute() {
          try {
            if (!bridge.running) bridge.start()
            const reply = await bridge.request('diag', {}, { timeoutMs: 5000 })
            const d = reply.diag || {}
            const lines = [
              `热键 F9(talk)=${d.hotkeyTalkOk ? '已注册' : '未注册'} · F10(stop)=${d.hotkeyStopOk ? '已注册' : '未注册'}`,
              `麦克风：opened=${d.micOpened} continuous=${d.continuous} inSpeech=${d.inSpeech} speechMs=${d.speechMs}`,
              `音频帧=${d.frames} 有声帧=${d.voicedFrames} rmsPeak=${d.rmsPeak} rmsLast=${d.rmsLast}（VAD 阈值约 0.022）`,
              `已切句=${d.segments} 已发 partial=${d.partials}`,
              `TTS：speaking=${d.ttsSpeaking} voice=${d.ttsVoice || ''}`,
              `uiState=${d.uiState}`,
              `播报时直接说话打断(barge-in)：${d.bargeIn ? '开' : '关'}${d.bargeRequested ? '（触发中）' : ''}`,
            ]
            // DSH 语音转写服务信息（provider / 语言 / 可选 provider）：识别精度与转写耗时主要取决于它
            try {
              const s = stt()
              if (!s) lines.push('语音转写：DSH speechToText 服务不可用（请启用官方语音输入 / voice-input bundle）')
              else {
                const snap = s.snapshot?.() || {}
                const sel = snap.selection || snap.current || null
                let provs = []
                try {
                  provs = (s.listProviders?.() || []).map((p) => {
                    if (!p) return '?'
                    const id = p.id || p.providerId || p.name || '?'
                    const langs = Array.isArray(p.languages) ? p.languages : []
                    return langs.length ? `${id}(${langs.join(',')})` : String(id)
                  })
                } catch { provs = [] }
                lines.push('语音转写服务：' + (sel ? JSON.stringify(sel).slice(0, 300) : '(无 selection)'))
                lines.push('可选 provider：' + (provs.length ? provs.join(' | ') : '(未知)'))
              }
            } catch (err) { lines.push('语音转写服务信息读取失败：' + clampModelError(err)) }
            return { ok: true, note: lines.join('\n') }
          } catch (err) {
            return { ok: false, note: '取 sidecar 诊断失败：' + clampModelError(err) }
          }
        },
      }), 'skydive-flow tool diag')
      ctx.effect(() => registerTool({
        name: 'skydive_flow_probe',
        description: '只读诊断：用 Windows UIA 查看当前焦点控件，或屏幕上某个归一化坐标(0..1000)处控件的可访问名称/类型（不移动鼠标、不点击）。用于核对高危操作门禁（点击/回车前的目标检查）会看到什么。',
        parameters: {
          type: 'object',
          properties: {
            x: { type: 'number', description: '0..1000 归一化横坐标（与 click 相同）' },
            y: { type: 'number', description: '0..1000 归一化纵坐标' },
            focus: { type: 'boolean', description: 'true=查当前焦点控件（可省略 x/y）' },
          },
        },
        output: toolOut,
        async execute(args = {}) {
          try {
            if (!bridge.running) return { ok: false, note: '桌面伴侣未运行' }
            const focus = args.focus === true || args.x == null || args.y == null
            const reply = await bridge.request('probe', focus ? { focus: true } : { x: Number(args.x), y: Number(args.y) }, { timeoutMs: 3000 })
            const t = (reply && reply.target) || {}
            const lines = [`目标：${t.name || '(无名)'}`, `控件类型：${t.controlType || '?'}`, `类名：${t.className || '?'}`]
            if (t.name) {
              const hit = assessRisk(t.name)
              lines.push('门禁判断：' + (hit ? `命中“${hit}”（点击/回车前会要求确认）` : '未命中高危词'))
            }
            if (t.error) lines.push('UIA 错误：' + t.error)
            return { ok: true, note: lines.join('\n') }
          } catch (err) {
            return { ok: false, note: '探测失败：' + clampModelError(err) }
          }
        },
      }), 'skydive-flow tool probe')
      ctx.effect(() => registerTool({
        name: 'skydive_flow_overlay',
        description: '在屏幕上画/清除指导标注（全屏置顶、鼠标穿透、不移动鼠标、不点击）。op=point|circle|arrow|label|clear；坐标 0..1000；circle 传 x2/y2 画椭圆框；arrow 需要 x2/y2；text 可选（label 必填）。用于教学/演示：把要点的位置圈出来、打标签或画箭头。',
        parameters: {
          type: 'object',
          properties: {
            op: { type: 'string', enum: ['point', 'circle', 'arrow', 'label', 'clear'] },
            x: { type: 'number', description: '0..1000 归一化横坐标' },
            y: { type: 'number', description: '0..1000 归一化纵坐标' },
            x2: { type: 'number', description: 'circle（椭圆框）或 arrow 的终点 x' },
            y2: { type: 'number', description: 'circle（椭圆框）或 arrow 的终点 y' },
            text: { type: 'string', description: '可选文字气泡（label 必填）' },
          },
          required: ['op'],
        },
        output: toolOut,
        async execute(args = {}) {
          try {
            const op = String(args.op || '').toLowerCase()
            if (!bridge.running) return { ok: false, note: '桌面伴侣未运行' }
            if (!['point', 'circle', 'arrow', 'label', 'clear'].includes(op)) return { ok: false, note: '不支持的 op：' + op }
            const action = { kind: 'overlay', op }
            if (op !== 'clear') {
              const x = Number(args.x), y = Number(args.y)
              if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1000 || y < 0 || y > 1000) return { ok: false, note: 'x/y 需要是 0..1000 的数字' }
              action.x = x; action.y = y
              if (args.x2 != null && args.y2 != null) {
                const x2 = Number(args.x2), y2 = Number(args.y2)
                if (!Number.isFinite(x2) || !Number.isFinite(y2) || x2 < 0 || x2 > 1000 || y2 < 0 || y2 > 1000) return { ok: false, note: 'x2/y2 需要是 0..1000 的数字' }
                if (op === 'circle' || op === 'arrow') { action.x2 = x2; action.y2 = y2 }
              }
              const text = args.text != null ? String(args.text).trim().slice(0, 120) : ''
              if (op === 'label' && !text) return { ok: false, note: 'label 需要 text' }
              if (text) action.text = text
              if (op === 'arrow' && (action.x2 == null || action.y2 == null)) return { ok: false, note: 'arrow 需要 x2/y2' }
            }
            await bridge.request('action', { action }, { timeoutMs: 5000 })
            return { ok: true, note: op === 'clear' ? '已清除屏幕标注' : '已在屏幕上标注' }
          } catch (err) {
            return { ok: false, note: '标注失败：' + clampModelError(err) }
          }
        },
      }), 'skydive-flow tool overlay')
      ctx.effect(() => registerTool({
        name: 'skydive_flow_listen',
        description: '打开或关闭 sidecar 的持续聆听（等同于点浮窗 / 按 Ctrl+Alt+F9）；用于测试麦克风与 VAD。',
        parameters: {
          type: 'object',
          properties: { on: { type: 'boolean', description: 'true=开始持续聆听，false=停止（会提交正在说的这一句）' } },
          required: ['on'],
        },
        output: toolOut,
        async execute(args = {}) {
          const on = Boolean(args.on)
          if (!bridge.running) bridge.start()
          if (!bridge.running) return { ok: false, note: '桌面伴侣未运行' }
          listenOn = bridge.send({ cmd: 'listen', on })
          return { ok: listenOn, note: on ? '已发送：开始持续聆听' : '已发送：停止聆听' }
        },
      }), 'skydive-flow tool listen')
      ctx.effect(() => registerTool({
        name: 'skydive_flow_models',
        description: '列出当前 DSH 可用于 Skydive Flow 的模型，以及哪些支持图片输入（视觉）；用于检查和选择看图模型。',
        parameters: {
          type: 'object',
          properties: { provider: { type: 'string', description: '可选：只看某个 provider' } },
        },
        output: toolOut,
        async execute(args = {}) {
          const lines = []
          try {
            const sel = pickModel()
            lines.push(`当前默认模型：${sel.provider} / ${sel.model}`)
            let providers = ctx.llm.listProviders?.() || []
            if (args.provider) providers = providers.filter((p) => p.id === args.provider)
            for (const p of providers.slice(0, 8)) {
              try {
                const models = await ctx.llm.listModels(p.id)
                const vision = models.filter((m) => Array.isArray(m.inputModalities) && m.inputModalities.includes('image')).map((m) => m.id)
                lines.push(`${p.id}: ${models.length} 个模型；支持图片: ${vision.length ? vision.slice(0, 6).join(', ') : '(未见声明)'}`)
              } catch (err) {
                lines.push(`${p.id}: listModels 失败 ${clampModelError(err)}`)
              }
            }
            return { ok: true, note: lines.join('\n') }
          } catch (err) {
            return { ok: false, note: clampModelError(err) }
          }
        },
      }), 'skydive-flow tool models')
      ctx.effect(() => registerTool({
        name: 'skydive_flow_stop',
        description: '立即急停 Skydive Flow 当前任务（取消模型流与未执行动作、清空待确认项）。',
        parameters: { type: 'object', properties: {} },
        output: toolOut,
        async execute() {
          engine.stop('tool')
          if (bridge.running) bridge.send({ cmd: 'speak_stop' })
          return { ok: true, note: `Skydive Flow 已急停（状态：${engine.state}）` }
        },
      }), 'skydive-flow tool stop')
      ctx.effect(() => registerTool({
        name: 'skydive_flow_confirm',
        description: '回答 Skydive Flow 当前的待确认项（允许/拒绝），等同于点浮窗的“允许/拒绝”或说“确认授权/拒绝”。',
        parameters: {
          type: 'object',
          properties: { approve: { type: 'boolean', description: 'true=允许，false=拒绝' } },
          required: ['approve'],
        },
        output: toolOut,
        async execute(args = {}) {
          if (engine.state !== 'confirming' || !engine.snapshot().pendingConfirm) {
            return { ok: false, note: '当前没有待确认项（状态：' + engine.state + '）' }
          }
          const approve = Boolean(args.approve)
          engine.approve(approve)
          return { ok: true, note: approve ? '已允许待确认操作' : '已拒绝待确认操作' }
        },
      }), 'skydive-flow tool confirm')
      ctx.effect(() => registerTool({
        name: 'skydive_flow_resume',
        description: '恢复被用户接管暂停的 Skydive Flow 任务：带着原目标、已完成动作和最新截图继续执行剩余步骤。',
        parameters: { type: 'object', properties: {} },
        output: toolOut,
        async execute() {
          if (engine.state !== 'paused') return { ok: false, note: '当前没有暂停的任务（状态：' + engine.state + '）' }
          void engine.resume().catch(() => {})
          return { ok: true, note: '已恢复，继续执行剩余步骤（可随时用 status 查看进度）' }
        },
      }), 'skydive-flow tool resume')
      ctx.effect(() => registerTool({
        name: 'skydive_flow_settings',
        description: '查看/修改并持久化 Skydive Flow 设置（保存到 ~/.dsh-skydive-flow/config.json）。可设置：tts、partialAsr、reflect、safetyGate、bargeIn（播报时可直接说话打断，默认开；回声大的设备可关）、floatingBar（是否显示左上角黑色悬浮条，默认开；关掉后黑条隐藏，热键 F9/F10、语音和 DSH 胶囊照常）、wakeWord（可选唤醒词：设置后只有以它开头的新语音指令才执行，防会议/视频人声；停止、允许/拒绝、继续不受限；留空=关闭）、protectedApps（额外受保护应用进程名，逗号分隔；命中时 type/key/click/scroll 直接被拒绝，默认内置 KeePass/1Password/Bitwarden/LastPass/LogonUI 等）、reflectTimeoutMs、maxVisualSteps、earlyMinChars、earlyActionPattern、visionModel、visionProvider、maxActionsPerRun、asrProvider（语音转写 provider：留空=跟随 DSH，如 deepseek-asr 或 sensevoice-local）、language（识别语言提示，如 zh）等。不传 set 时返回当前设置。',
        parameters: {
          type: 'object',
          properties: {
            set: { type: 'object', description: '要修改的键值，例如 {"tts": false, "maxVisualSteps": 5, "earlyMinChars": 8}', additionalProperties: true },
          },
        },
        output: toolOut,
        async execute(args = {}) {
          const patch = args && typeof args.set === 'object' && args.set && !Array.isArray(args.set) ? args.set : null
          if (patch) return persistSettings(patch)
          return { ok: true, note: '当前设置：' + JSON.stringify(effectiveSettings(), null, 2) }
        },
      }), 'skydive-flow tool settings')
      ctx.effect(() => registerTool({
        name: 'skydive_flow_voice',
        description: '把一段 16kHz 单声道 PCM16 WAV 语音文件送入 Skydive Flow 的语音链路：sidecar 用与麦克风相同的能量 VAD 切句 → 宿主用 DSH speechToText 转写 → 引擎执行桌面指令。用于自动化测试/回放（真实麦克风走全局热键或「开始聆听」）。',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'WAV 文件绝对路径' },
            wait: { type: 'boolean', description: '是否等待转写与任务结束（默认 true）' },
            realtime: { type: 'boolean', description: 'true=按真实语速回放（每 100ms 一帧），用于验证边说边做；默认 false 立即回放' },
          },
          required: ['path'],
        },
        output: toolOut,
        async execute(args = {}) {
          const file = String(args.path ?? '').trim()
          if (!file) return { ok: false, note: 'path 不能为空' }
          let b64
          try { b64 = readFileSync(file).toString('base64') } catch (err) {
            return { ok: false, note: '读取 WAV 失败：' + clampModelError(err) }
          }
          const beforeSeq = seq
          try {
            await bridge.request('feed_wav', { wav: b64, realtime: Boolean(args.realtime) }, { timeoutMs: 20000 })
          } catch (err) {
            return { ok: false, note: 'WAV 注入失败：' + clampModelError(err) }
          }
          if (args.wait !== false) {
            const started = Date.now()
            while (Date.now() - started < 15000) {
              if (eventsBuf.some((e) => e.seq > beforeSeq && e.kind === 'transcript')) break
              await new Promise((r) => setTimeout(r, 120))
            }
            let timer
            await Promise.race([engine.whenIdle(), new Promise((r) => { timer = setTimeout(r, 25000) })])
            clearTimeout(timer)
          }
          const s = snapshot()
          const transcript = eventsBuf.filter((e) => e.seq > beforeSeq && e.kind === 'transcript').map((e) => e.text).join(' / ')
          const recent = eventsBuf.filter((e) => e.seq > beforeSeq && (e.kind === 'error' || e.kind === 'asr_empty' || e.kind === 'log' || e.kind === 'sidecar_ready' || e.kind === 'sidecar_exit'))
            .slice(-6).map((e) => e.kind === 'error' ? `error: ${e.message}` : e.kind === 'log' ? `log: ${e.message}` : e.kind).join(' | ')
          const lines = [
            `转写：${transcript || '(无)'}`,
            `Skydive Flow 状态：${s.state}${s.pendingConfirm ? `（待确认：${s.pendingConfirm}）` : ''}`,
            s.reply ? `回复：${s.reply}` : '',
            `动作：${s.actions.length ? s.actions.map((a) => a.kind + (a.x != null ? `(${Math.round(a.x)},${Math.round(a.y)})` : '')).join(' → ') : '(无)'}`,
            s.error ? `错误：${s.error}` : '',
            recent ? `事件：${recent}` : '',
          ].filter(Boolean)
          return { ok: !s.error && Boolean(transcript), note: lines.join('\n') }
        },
      }), 'skydive-flow tool voice')
    }
  }

  // ---------------- RPC 给 Client 浮层 ----------------
  const snapshot = () => ({
    ...engine.snapshot(),
    app: 'skydive-flow',
    version: VERSION,
    sidecar: { available: sidecarAvailable(), running: bridge.running },
    model: (() => { try { return pickModel() } catch (err) { return { error: clampModelError(err) } } })(),
    listening: listenOn,
    settings: effectiveSettings(),
    latency: computeLatency(),
    frames: { streamed: streamFrameCount, lastTs: latestStreamFrame?.ts || 0 },
    events: recentEvents(),
  })

  const handler = async (method, payload = {}) => {
    switch (method) {
      case 'status':
        return snapshot()
      case 'submit': {
        const text = String(payload?.text ?? '').trim()
        if (!text) return { accepted: false, ...snapshot() }
        void engine.submitText(text).catch(() => {})
        return { accepted: true, ...snapshot() }
      }
      case 'stop': {
        engine.stop('ui')
        if (bridge.running) {
          bridge.send({ cmd: 'speak_stop' })
          bridge.send({ cmd: 'overlay_clear' })
        }
        return { ok: true, ...snapshot() }
      }
      case 'confirm': {
        const approve = Boolean(payload?.approve)
        pushEvent({ kind: 'confirm_answer', approve, via: 'ui' })
        engine.approve(approve)
        if (bridge.running) bridge.send({ cmd: 'speak_stop' })
        return { ok: true, ...snapshot() }
      }
      case 'listen': {
        const on = Boolean(payload?.on)
        if (on) {
          if (!bridge.running) bridge.start()
          if (!bridge.running) return { ok: false, error: '桌面伴侣未运行（sidecar 可执行文件缺失）', ...snapshot() }
          listenOn = bridge.send({ cmd: 'listen', on: true })
        } else {
          listenOn = !bridge.send({ cmd: 'listen', on: false })
          if (!bridge.running) listenOn = false
        }
        return { ok: true, ...snapshot() }
      }
      case 'settings':
        return { ok: true, settings: effectiveSettings(), ...snapshot() }
      case 'set-settings':
        return { ...persistSettings(payload?.set && typeof payload.set === 'object' ? payload.set : {}), ...snapshot() }
      case 'restart-sidecar': {
        bridge.stop()
        const ok = sidecarAvailable() ? bridge.start() : false
        return { ok, ...snapshot() }
      }
      default:
        return { ok: false, error: `unknown method: ${method}` }
    }
  }

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => ctx.connection.rpc.handle('/skydive-flow', handler), 'skydive-flow rpc')
    ctx.effect(() => () => {
      disposed = true
      try { bridge.stop() } catch {}
      try { engine.dispose() } catch {}
    }, 'skydive-flow cleanup')
  } else {
    ctx.connection.rpc.handle('/skydive-flow', handler)
  }

  log(`v${VERSION} ready (sidecar=${sidecarAvailable() ? 'available' : 'missing'})`)
  return { name, version: VERSION, engine, bridge, snapshot }
}
