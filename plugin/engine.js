/**
 * Skydive Flow — 全双工实时编排引擎（与宿主无关，纯 ESM）
 *
 * 设计目标：
 *  - 流式动作：Fast Decider 的文本增量按“一行一条动作”即时解析、即时执行。
 *  - 双工：执行期间照常接收 final/partial，新指令触发 steer（保留已完成步骤、重跑决策）。
 *  - 打断/急停：stop() 取消一切；confirm 动作停在待确认状态。
 *  - 与 DSH 解耦：decide / actuator / frameProvider 全部由宿主注入，便于单测与替换。
 *
 * 行协议（见 docs/ARCHITECTURE.md §4）：
 *   click [right|double] x y | move x y | type 文本 | key ctrl+c
 *   scroll dx dy | wait ms | say 文本 | confirm 文本 | done [文本]
 * 坐标一律为 0..1000 归一化值（由 sidecar / actuator 换算为真实像素）。
 */
import { EventEmitter } from 'node:events'

export const DEFAULT_CONFIG = {
  partialStableMs: 350,
  partialCommitMinIntervalMs: 0,
  minPartialChars: 4,
  earlyMinChars: 0,
  earlyActionPattern: '',
  confirmTimeoutMs: 120000,
  frameMaxAgeMs: 5000,
  maxActionsPerRun: 80,
  maxReflections: 1,
  maxVisualSteps: 1,
}

/** 高危操作关键词（本地安全门禁）：命中点击目标/焦点控件的可访问名称时，必须先让用户确认。
 *  只在不命中时放行；命中只增加一次确认，不直接拒绝。中英文各一份，英文按整词匹配。 */
export const RISK_WORDS = [
  '删除', '删掉', '移除', '卸载', '格式化', '清空', '重置', '恢复出厂', '抹掉', '抹除',
  '支付', '付款', '下单', '提交订单', '确认订单', '转账', '发送', '发布', '购买', '立即购买',
  '退款', '注销', '永久删除', '丢弃', '不保存', '放弃', '覆盖', '替换', '关闭账号', '关闭账户',
  '退出登录', '退出账号', '关机', '重启', '取消订阅', '退订', '授权', '允许访问', '立即开通',
  '同意并继续', '确认删除', '确认付款', '确认支付', '立即支付', '马上支付', '确认转账', '注销账号',
]
export const RISK_WORDS_EN = [
  'delete', 'remove', 'uninstall', 'format', 'erase', 'wipe', 'reset', 'factory reset', 'clear all',
  'pay now', 'payment', 'purchase', 'buy now', 'place order', 'checkout', 'transfer', 'send', 'publish',
  'post', 'submit', 'refund', 'sign out', 'log out', 'shutdown', 'shut down', 'restart', 'reboot',
  'discard', "don't save", 'do not save', 'overwrite', 'replace', 'cancel subscription', 'deactivate',
  'close account', 'allow', 'grant access', 'confirm payment', 'confirm order', 'confirm delete',
]
const RISK_EN_RE = RISK_WORDS_EN.map((w) => new RegExp(`(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`))
const RISK_CJK_BY_LEN = [...RISK_WORDS].sort((a, b) => b.length - a.length)
const RISK_EN_BY_LEN = RISK_WORDS_EN
  .map((w, i) => ({ w, i }))
  .sort((a, b) => b.w.length - a.w.length)

/** 判断一个目标标签是否像高危操作，命中返回最长的关键词（更具体的描述），否则返回 null。空名称永不命中。 */
export function assessRisk(name) {
  const raw = String(name ?? '').trim()
  if (!raw) return null
  const compact = raw.replace(/\s+/g, '').toLowerCase()
  for (const w of RISK_CJK_BY_LEN) if (compact.includes(w.toLowerCase())) return w
  const latin = raw.toLowerCase().replace(/\s+/g, ' ')
  for (const { w, i } of RISK_EN_BY_LEN) if (RISK_EN_RE[i].test(latin)) return w
  return null
}

/** 回车/空格的目标是聊天输入框时，同样视为“发送消息”这类高危提交。 */
export function looksLikeMessageInput(name) {
  const s = String(name ?? '').replace(/\s+/g, '').toLowerCase()
  if (!s) return false
  return /消息|输入|回复|评论|留言|提问|message|chat|reply|comment|compose/.test(s)
}

// 语音回答待确认项的归类：'allow' | 'deny' | 'other'。
// “other” 在确认状态下表示用户说的是一条新指令/更正（Host 会放弃旧任务并以新指令重跑），不能傻等 120 秒超时。
const CONFIRM_ALLOW_RE = /^(?:确认授权|确认执行|确认|允许执行|允许|同意|可以|好的|好|行|是|是的|对|对的|没问题|继续|执行|确定|yes|ok)[。.!！\s]*$/i
const CONFIRM_DENY_RE = /^(?:拒绝|不允许|不同意|取消|不行|不用了?|不用|算了|不要了?|不要|先别|别|否|no)[。.!！\s]*$/i
export function classifyConfirmReply(text) {
  const t = String(text ?? '').replace(/\s+/g, '')
  if (!t) return 'other'
  if (CONFIRM_ALLOW_RE.test(t)) return 'allow'
  if (CONFIRM_DENY_RE.test(t)) return 'deny'
  return 'other'
}

/** 语音“停止”类口令（partial / final 共用）：容忍重复、语气词与短后缀（“停止，停。”“停一下”“停下来吧”），
 *  但整句必须只有停止的意思——不能把“停止播放音乐”这类正常指令误判成停止。 */
export function isStopCommand(text) {
  let t = String(text ?? '').replace(/[\s。.!！,，、?？~～]/g, '')
  t = t.replace(/^(?:请|快|赶紧|立刻|马上|先|给我)+/, '')
  if (!t || t.length > 10) return false
  if (/^(?:停止|停下|停|急停|取消任务|取消当前任务|取消|算了|中断|别动|别动了|不要动|不要执行|暂停|stop|停一停|等一等|等等)+$/i.test(t)) return true
  if (/^(?:停止|停下|停|急停|取消|暂停|别动|先停)(?:吧|啊|呀|一下|一下|等一下|下来?|下来吧)$/i.test(t)) return true
  if (/^(?:不要|别|不用)(?:再)?(?:继续|执行|动手|做了|弄了|搞了|说了?)(?:吧|了|啊)?$/.test(t)) return true
  return false
}

/** 可选唤醒词门控（防会议/视频/环境人声被当成指令）：配置了 wakeWord 时，新指令必须以它开头（忽略空格与标点、大小写）；
 *  返回去掉唤醒词后的指令文本；未配置 wakeWord 时原样返回；没以唤醒词开头返回 null。
 *  停止、允许/拒绝、继续等控制口令由调用方在此之前处理，不受唤醒词限制。 */
export function stripWakeWord(text, wakeWord) {
  const w = String(wakeWord ?? '').trim()
  const t = String(text ?? '').trim()
  if (!w) return t
  const norm = (s) => s.replace(/[\s,，。.!！、?？~～]/g, '').toLowerCase()
  const nt = norm(t), nw = norm(w)
  if (!nw || !nt.startsWith(nw)) return null
  let count = 0, i = 0
  for (; i < t.length && count < nw.length; i++) {
    if (!/[\s,，。.!！、?？~～]/.test(t[i])) count++
  }
  return t.slice(i).replace(/^[\s,，。.!！、?？~～]+/, '').trim()
}

// ---------------- “只说不做却声称完成”的检测（宿主在 done 时校验/纠偏） ----------------
const ACTION_REQUEST_RE = /最小化|最大化|还原|收起|关闭|打开|启动|运行|点击|单击|双击|点(?:一下|那个|这个|它|住|右上|左上|右下|左下|关闭|叉)|右键|输入|键入|打字|发送|删除|删掉|清空|清除|保存|复制|粘贴|移动|移到|拖|滚动|滚一?下|切换|切到|翻页|按下|按一下|回车|搜索|全屏|隐藏|显示桌面|回到桌面|截图|关掉|开一下/
const EXPLAIN_RE = /解释|怎么|如何|为什么|为啥|是什么|什么意思|啥意思|教我|教一下|演示|指给我看|指一下|在哪里|在哪|讲解|讲一下|说说|介绍|区别|你觉得|看看在|原理|教程/
/** 用户这句话是不是在要求“真的去做”（而不是问怎么做/让讲解）——只对明确的动作请求做“只说不做”校验。 */
export function looksLikeActionRequest(text) {
  const t = String(text ?? '').trim()
  if (!t || t.length > 600) return false
  if (/\[系统校验\]/.test(t)) return false
  return ACTION_REQUEST_RE.test(t) && !EXPLAIN_RE.test(t)
}
const CLAIM_RE = /(?:已经?|已帮你|已为你|已给你|帮你|给你).{0,14}(?:最小化|最大化|还原|收起|关闭|打开|启动|移动|点击|输入|删除|发送|保存|复制|粘贴|滚动|完成|执行|处理|设置|按下|按了|切换|切到|清空|清除|关掉|关好|做好了)|(?:最小化|最大化|还原|收起|关闭|打开|启动|移动|点击|输入|删除|发送|保存|复制|粘贴|滚动|完成|搞定|弄好|做好|处理|设置|按下|按了|切换|切到|清空|清除|关掉|做好了)(?:了|好了|完了|掉了|啦)|搞定了|完成了|弄好了|做好了|处理好了|已就绪/
/** 模型回复是否在声称“已经做了某个桌面动作/任务已完成”。 */
export function looksLikeCompletionClaim(text) {
  return CLAIM_RE.test(String(text ?? ''))
}

// ---------------- 本地即时指令（绕过模型，零等待） ----------------
// 只匹配“意思完全确定、不需要看屏幕就能做”的短命令；任何不确定/复合/否定说法都交回模型。
const INSTANT_ANCHORS = [
  ['左上角', 20, 20], ['右上角', 980, 20], ['左下角', 20, 980], ['右下角', 980, 980],
  ['左上', 20, 20], ['右上', 980, 20], ['左下', 20, 980], ['右下', 980, 980],
  ['中央', 500, 500], ['中心', 500, 500], ['中间', 500, 500], ['正中', 500, 500],
]
const INSTANT_CORNER_LABEL = { 左上: '左上角', 右上: '右上角', 左下: '左下角', 右下: '右下角' }
const INSTANT_COMPOUND = /并|然后|接着|再|同时|后|点击|双击|输入|打开|关闭|保存|删除|发送|复制|粘贴|选中|按下|按住|滚动|拖/
const INSTANT_NEGATION = /不要|别|不用|不必|停止|取消|拒绝|算了/

// “把刚刚最小化的界面打开”这类恢复上一个最小化窗口的指令：句子里常含“打开/再/然后”，必须在 INSTANT_COMPOUND 之前匹配。
// sidecar 用 WinEventHook 跟踪最近被最小化的 HWND，restore_last 精确恢复那一个窗口（不是 win+shift+m 的全部恢复）。
const WIN_UI = '(?:窗口|界面|页面|应用|程序|软件|它|窗|创)'
const RECENT_WIN = '(?:刚刚|刚才|刚|方才|之前|前面|上次|上一次|上一步)?'
const MIN_ED = '(?:最小化|收起|收掉)(?:了|的|掉)?'
const OPEN_WIN = '(?:再|重新)?(?:打开|恢复|还原|调出来|弄出来|叫出来|开回来|放出来|显示出来)'
const RESTORE_TAIL = '(?:一下|吧|回来|出来|到前台|到前面)?'
const RESTORE_LEAD = '(?:再|然后|接着|帮我|请|麻烦)?'
const RESTORE_LAST_RES = [
  new RegExp(`^${RESTORE_LEAD}(?:把|将)?${RECENT_WIN}(?:被)?${MIN_ED}(?:的|了)?(?:那个|这个|它)?${WIN_UI}?(?:给)?${OPEN_WIN}${RESTORE_TAIL}$`),
  new RegExp(`^${RESTORE_LEAD}${OPEN_WIN}${RECENT_WIN}(?:被)?${MIN_ED}(?:的|了)?(?:那个|这个|它)?${WIN_UI}?${RESTORE_TAIL}$`),
  new RegExp(`^${RESTORE_LEAD}(?:把|将)?${RECENT_WIN}(?:的|那个|这个|它)?${WIN_UI}(?:给)?${OPEN_WIN}${RESTORE_TAIL}$`),
  new RegExp(`^${RESTORE_LEAD}${OPEN_WIN}${RECENT_WIN}(?:的|那个|这个|它)?${WIN_UI}${RESTORE_TAIL}$`),
  // 省略了“打开/恢复”的残句：最小化的窗/创、把刚刚最小化的窗口、刚刚最小化的界面。
  // 注意“最小化窗口/最小化这个窗口”是命令，不能被这里误判；因此要求有“刚刚/刚才…”或“最小化的”。
  new RegExp(`^${RESTORE_LEAD}(?:把|将)?(?:(?:刚刚|刚才|刚|方才|之前|前面|上次|上一次|上一步)(?:被)?(?:最小化|收起|收掉)(?:了|的|掉)?(?:的|了)?(?:那个|这个|它)?${WIN_UI}|(?:被)?最小化的(?:那个|这个|它)?${WIN_UI})${RESTORE_TAIL}$`),
]
const RESTORE_ALL_RES = [
  new RegExp(`^${RESTORE_LEAD}(?:把|将)?(?:所有|全部)(?:被)?(?:最小化|收起)(?:了|的|掉)?(?:的|了)?${WIN_UI}?(?:都)?(?:再|重新)?(?:打开|恢复|还原)(?:一下|吧|回来)?$`),
  new RegExp(`^${RESTORE_LEAD}(?:再|重新)?(?:打开|恢复|还原)(?:所有|全部)(?:被)?(?:最小化|收起)(?:了|的|掉)?(?:的|了)?${WIN_UI}?(?:一下|吧|回来)?$`),
]

function instantNormalize(text) {
  return String(text ?? '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。！？、,.!?;；:：~～"“”'‘’]/g, '')
    .replace(/^(?:请|麻烦|帮我|请你|麻烦你|能不能|可以|帮我)+/, '')
}

/**
 * 把一条“完全确定”的短命令翻译成 DSL（直接执行，不调用模型）。不确定就返回 null，交回模型。
 * 覆盖：当前窗口最小化/最大化/还原、显示桌面、鼠标移到屏幕指定位置、少量纯寒暄。
 */
export function buildInstantPlan(text) {
  const t = instantNormalize(text)
  if (!t || t.length > 40) return null
  if (/^取消最大化$/.test(t)) return 'window restore\nsay 已还原窗口。\ndone'
  if (INSTANT_NEGATION.test(t)) return null
  // 纯寒暄：不走模型（“你好”“谢谢”等），也不碰桌面
  if (/^(?:你好|您好|嗨|哈喽|hi|hello|hey|在吗|在不在|早上好|晚上好|下午好)$/i.test(t)) return 'say 我在。想让我做什么？\ndone'
  if (/^(?:谢谢|多谢|感谢|thanks|thankyou)$/i.test(t)) return 'say 不客气。\ndone'
  if (/^(?:你是谁|你叫什么|你叫什么名字|你是什么)$/.test(t)) return 'say 我是 Skydive Flow，用语音或文字指挥你的电脑。\ndone'
  // 恢复“刚刚最小化的那个窗口”：必须在 INSTANT_COMPOUND 前，否则“打开/再”会被当成复合指令交回模型。
  if (RESTORE_LAST_RES.some((re) => re.test(t))) return 'window restore_last\nsay 已恢复刚刚最小化的窗口。\ndone'
  if (RESTORE_ALL_RES.some((re) => re.test(t))) return 'key win+shift+m\nsay 已恢复所有最小化窗口。\ndone'
  if (INSTANT_COMPOUND.test(t)) return null
  if (/^(?:显示桌面|回到桌面|切到桌面|去桌面|收起所有窗口|收起全部窗口|最小化所有(?:窗口|程序|应用)|最小化全部(?:窗口|程序|应用)|最小化所有窗口和程序)$/.test(t)) {
    return 'key win+d\nsay 已显示桌面。\ndone'
  }
  // “最小化桌面”在口语里常指“把当前最上层那个窗口收起来”，而不是 Win+D（收起全部窗口）。
  // 本插件按“当前前台窗口”处理；要收起全部窗口请说“显示桌面 / 最小化所有窗口 / 把桌面所有窗口都最小化”。
  if (/^(?:把|将)?(?:这个|当前|最上层|最上面|最前面的?|顶层|前台|活动的?)?桌面(?:上的)?(?:给)?最小化(?:一下|吧)?$/.test(t)
    || /^最小化(?:这个|当前|最上层|最上面|最前面)?桌面(?:上的)?(?:窗口|页面)?(?:一下|吧)?$/.test(t)) {
    return 'window minimize\nsay 已最小化当前最上面的窗口。\ndone'
  }
  // 窗口控制必须整句就是这一件事：动词后置（把当前窗口最小化）或动词前置（最小化当前窗口），不带别的动作。
  // “窗/创”是 ASR 对“窗口”的常见误识别（如“最小化的创。”）：只在整句就是窗口控制时接受，避免交回模型后乱按快捷键。
  const winObj = '(?:当前|现在|这个|这|整个|最上层|最上面|最前面|顶层|前台|活动)?(?:桌面上的|屏幕上的)?(?:的)?(?:窗口|窗|创|页面|界面|应用|程序|它)?'
  const winTail = '(?:吧|一下)?'
  const winMin = new RegExp(`^(?:把|将)?${winObj}(?:给)?最小化${winTail}$`)
  const winMax = new RegExp(`^(?:把|将)?${winObj}(?:给)?最大化${winTail}$`)
  const minFirst = new RegExp(`^最小化${winObj}${winTail}$`)
  const maxFirst = new RegExp(`^最大化${winObj}${winTail}$`)
  if (winMin.test(t) || minFirst.test(t)) return 'window minimize\nsay 已最小化当前窗口。\ndone'
  if (winMax.test(t) || maxFirst.test(t)) return 'window maximize\nsay 已最大化当前窗口。\ndone'
  if (new RegExp(`^(?:把|将)?${winObj}(?:给)?(?:还原|恢复)(?:窗口|页面)?(?:大小)?${winTail}$`).test(t)
    || new RegExp(`^(?:还原|恢复)${winObj}(?:大小)?${winTail}$`).test(t)
    || /^(?:窗口|桌面)?(?:还原|恢复)(?:窗口|页面|大小|一下)?$/.test(t)) {
    return 'window restore\nsay 已还原窗口。\ndone'
  }
  const m = /^(?:把|将)?(?:鼠标|光标|指针)?(?:移动|移|放|挪)(?:一下)?(?:鼠标|光标|指针)?(?:到|至|去)?(?:屏幕|桌面)?(?:的)?(?:正)?(左上角|右上角|左下角|右下角|左上|右上|左下|右下|中央|中心|中间|正中)(?:位置|那里|这里|吧|一下)?$/.exec(t)
  if (m) {
    const hit = INSTANT_ANCHORS.find(([name]) => name === m[1])
    if (hit) {
      const where = INSTANT_CORNER_LABEL[hit[0]] || (hit[1] === 500 ? '中央' : hit[0])
      return `move ${hit[1]} ${hit[2]}\nsay 已移动到屏幕${where}。\ndone`
    }
  }
  return null
}

// ---------------- 本地应用启动（即时，不经过模型） ----------------
// 从“打开 / 启动 / 开一下 X”里取出应用名；是否真的能即时启动由 host 的本地快捷方式索引决定，找不到就交回模型。
export function extractAppLaunchQuery(text) {
  const t = instantNormalize(text)
  if (!t || t.length > 24) return null
  if (INSTANT_NEGATION.test(t)) return null
  const m = /^(?:打开|开启|启动|开一下|开下|运行)(?:一下)?(.+?)(?:吧|一下)?$/.exec(t)
  if (!m || !m[1]) return null
  const q = m[1]
  // 应用名里不能夹带别的动作/连词（“打开记事本并输入你好”不是纯启动）
  if (/并|然后|接着|再|同时|后|点击|双击|输入|关闭|保存|删除|发送|复制|粘贴|选中|按下|按住|滚动|拖/.test(q)) return null
  return q
}

// 常见叫法 → 快捷方式名称候选（只在本地索引里查找，不联网、不调用模型）
export const APP_ALIASES = {
  '浏览器': ['Microsoft Edge', 'Google Chrome', 'Chrome', 'Edge'],
  '谷歌浏览器': ['Google Chrome', 'Chrome'],
  'edge': ['Microsoft Edge'],
  'chrome': ['Google Chrome', 'Chrome'],
  '记事本': ['记事本', 'Notepad'],
  '计算器': ['计算器', 'Calculator'],
  '画图': ['画图', 'Paint'],
  '资源管理器': ['文件资源管理器', 'File Explorer', 'explorer'],
  '文件管理器': ['文件资源管理器', 'File Explorer', 'explorer'],
  '命令提示符': ['命令提示符', 'Command Prompt'],
  '终端': ['Windows Terminal', 'Windows 终端', '终端'],
  '设置': ['设置', 'Settings'],
}

function appNorm(s) {
  return String(s || '').toLowerCase().replace(/\s+/g, '').replace(/[（）()\-_·]/g, '')
}

/** 在本地快捷方式列表里按名称/别名选一个最匹配的；宁可返回 null 也不猜。 */
export function pickAppShortcut(items, query) {
  if (!Array.isArray(items) || !items.length || !query) return null
  // 先做“精确/前缀”匹配；中文泛化词绝不做包含匹配，避免“设置”→Reset Spyder Settings、“终端”→东方财富终端 这类误选。
  const strict = (target) => {
    const n = appNorm(target)
    if (!n) return null
    let best = null
    for (const it of items) {
      const name = appNorm(it && it.name)
      if (!name) continue
      let score = 0
      if (name === n) score = 100
      else if (name.startsWith(n)) score = 80 - (name.length - n.length)
      if (score > 0 && (!best || score > best.score)) best = { it, score }
    }
    return best ? best.it : null
  }
  const direct = strict(query)
  if (direct) return direct
  const aliases = APP_ALIASES[appNorm(query)]
  if (aliases) {
    for (const a of aliases) {
      const hit = strict(a)
      if (hit) return hit
    }
  }
  // 仅对 ASCII 查询做“包含”兜底（如 code → Visual Studio Code）
  if (/^[a-z0-9][a-z0-9 .+#_-]*$/i.test(String(query).trim())) {
    const q = appNorm(query)
    let best = null
    for (const it of items) {
      const name = appNorm(it && it.name)
      if (!name || !name.includes(q)) continue
      const score = 60 - (name.length - q.length) * 0.5
      if (!best || score > best.score) best = { it, score }
    }
    if (best) return best.it
  }
  return null
}

function toFiniteNumber(s) {
  if (s === '' || s == null) return NaN
  const n = Number(s)
  return Number.isFinite(n) ? n : NaN
}

function parseXY(parts) {
  if (parts.length < 2) return null
  const x = toFiniteNumber(parts[0])
  const y = toFiniteNumber(parts[1])
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  if (x < 0 || x > 1000 || y < 0 || y > 1000) return null
  return [x, y]
}

/** 解析一行 DSL 为动作对象；空行/注释/无法识别返回 null。 */
export function parseActionLine(raw) {
  let line = String(raw ?? '').trim()
  if (!line) return null
  // 容忍模型偶尔输出的列表前缀与反引号
  line = line.replace(/^[-*>]\s+/, '').replace(/^\d+[.)、]\s*/, '')
  if (line.startsWith('`') && line.endsWith('`')) line = line.slice(1, -1).trim()
  const m = /^([a-zA-Z_][\w-]*)\b\s*(.*)$/.exec(line)
  if (!m) return null
  const verb = m[1].toLowerCase()
  const rest = (m[2] || '').trim()
  const parts = rest ? rest.split(/[\s,]+/).filter(Boolean) : []

  switch (verb) {
    case 'click': {
      let button = 'left'
      let count = 1
      let p = parts
      if (p[0] === 'right' || p[0] === 'rightclick') { button = 'right'; p = p.slice(1) }
      else if (p[0] === 'double' || p[0] === 'doubleclick' || p[0] === 'dblclick') { count = 2; p = p.slice(1) }
      else if (p[0] === 'left') { p = p.slice(1) }
      const xy = parseXY(p)
      let clicked = xy
      if (!clicked) {
        // 容忍 key=value 形式：click x=512 y=500 button=left count=1
        const kv = {}
        for (const tok of parts) {
          const i = tok.indexOf('=')
          if (i > 0) kv[tok.slice(0, i).toLowerCase()] = tok.slice(i + 1)
        }
        if (kv.x != null && kv.y != null) {
          if (kv.button === 'right') button = 'right'
          else if (kv.button === 'middle') button = 'middle'
          else if (kv.button) button = 'left'
          if (kv.count != null && Number(kv.count) === 2) count = 2
          clicked = parseXY([kv.x, kv.y])
        }
      }
      if (!clicked) return null
      return { kind: 'click', x: clicked[0], y: clicked[1], button, count }
    }
    case 'rightclick': {
      const xy = parseXY(parts)
      return xy ? { kind: 'click', x: xy[0], y: xy[1], button: 'right', count: 1 } : null
    }
    case 'doubleclick':
    case 'dblclick': {
      const xy = parseXY(parts)
      return xy ? { kind: 'click', x: xy[0], y: xy[1], button: 'left', count: 2 } : null
    }
    case 'move': {
      const xy = parseXY(parts)
      return xy ? { kind: 'move', x: xy[0], y: xy[1] } : null
    }
    case 'type': {
      if (!rest) return null
      return { kind: 'type', text: rest }
    }
    case 'key': {
      if (!rest) return null
      const combo = rest.toLowerCase().split('+').map((s) => s.trim()).filter(Boolean)
      if (!combo.length) return null
      return { kind: 'key', combo }
    }
    case 'scroll': {
      if (parts.length < 2) return null
      const dx = toFiniteNumber(parts[0]); const dy = toFiniteNumber(parts[1])
      if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null
      return { kind: 'scroll', dx, dy }
    }
    case 'wait': {
      const ms = toFiniteNumber(parts[0])
      if (!Number.isFinite(ms)) return null
      return { kind: 'wait', ms }
    }
    case 'say': return rest ? { kind: 'say', text: rest } : null
    case 'confirm': return { kind: 'confirm', text: rest || '确认执行这个操作？' }
    case 'window': {
      const op = (parts[0] || '').toLowerCase()
      if (op === 'minimize' || op === 'maximize' || op === 'restore' || op === 'restore_last') return { kind: 'window', op }
      return null
    }
    case 'launch': {
      // 参数是 base64url 编码的本地 .lnk 绝对路径（由 Host 的应用索引产生，模型无法凭空构造）
      if (!rest || rest.length > 2048) return null
      try {
        const path = Buffer.from(rest, 'base64url').toString('utf8')
        if (!path || path.includes('\u0000')) return null
        return { kind: 'launch', path }
      } catch { return null }
    }
    case 'clear':
      return { kind: 'overlay', op: 'clear' }
    case 'point':
    case 'label':
    case 'circle':
    case 'arrow': {
      // 屏幕叠加指导层（只显示，不点击）：
      //   point x y [文字] / circle x y [文字] / circle x1 y1 x2 y2 [文字]（圈一个矩形区域）
      //   arrow x1 y1 x2 y2 [文字] / label x y 文字
      const num = '(-?\\d+(?:\\.\\d+)?)'
      const fourRe = new RegExp('^' + num + '[\\s,]+' + num + '[\\s,]+' + num + '[\\s,]+' + num + '(?:[\\s,]+(.*))?$')
      const twoRe = new RegExp('^' + num + '[\\s,]+' + num + '(?:[\\s,]+(.*))?$')
      const inRange = (v) => Number.isFinite(v) && v >= 0 && v <= 1000
      const four = fourRe.exec(rest)
      if (four) {
        const x = Number(four[1]), y = Number(four[2]), x2 = Number(four[3]), y2 = Number(four[4])
        if (![x, y, x2, y2].every(inRange)) return null
        const text = (four[5] || '').trim().slice(0, 120)
        if (verb === 'arrow') return { kind: 'overlay', op: 'arrow', x, y, x2, y2, ...(text ? { text } : {}) }
        if (verb === 'circle') return { kind: 'overlay', op: 'circle', x, y, x2, y2, ...(text ? { text } : {}) }
        return null
      }
      const two = twoRe.exec(rest)
      if (!two) return null
      const x = Number(two[1]), y = Number(two[2])
      if (!inRange(x) || !inRange(y)) return null
      const text = (two[3] || '').trim().slice(0, 120)
      if (verb === 'point') return { kind: 'overlay', op: 'point', x, y, ...(text ? { text } : {}) }
      if (verb === 'label') return text ? { kind: 'overlay', op: 'label', x, y, text } : null
      if (verb === 'circle') return { kind: 'overlay', op: 'circle', x, y, ...(text ? { text } : {}) }
      return null
    }
    case 'done': return { kind: 'done', text: rest }
    case 'look':
    case 'see':
    case 'again': return { kind: 'look', text: rest }
    default: return null
  }
}

/** 行协议增量解析器：push 返回本次已完整的动作；flush 处理末尾无换行的最后一行。 */
export class StreamingActionParser {
  constructor() { this.buffer = '' }
  push(delta) {
    this.buffer += String(delta ?? '')
    const out = []
    let idx
    while ((idx = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, idx)
      this.buffer = this.buffer.slice(idx + 1)
      const action = parseActionLine(line)
      if (action) out.push(action)
    }
    return out
  }
  flush() {
    const line = this.buffer.trim()
    this.buffer = ''
    const action = parseActionLine(line)
    return action ? [action] : []
  }
  pending() { return this.buffer }
}

function abortError() {
  const e = new Error('aborted')
  e.name = 'AbortError'
  return e
}

function abortableSleep(ms, signal) {
  if (!(ms > 0)) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = () => { clearTimeout(timer); resolve() }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** 语音 partial 比较用：忽略标点/空白，避免 ASR 标点抖动被当成内容变化。 */
function normalizeSpeech(s) {
  return String(s ?? '').replace(/[\s，。！？、,.!?;；:："“”'']/g, '')
}

export class SkydiveFlow {
  /**
   * @param {object} opts
   * @param {(ctx:{text:string,frame:any,history:any[]},{signal:AbortSignal})=>any} opts.decide
   *       返回 string、Promise<string> 或 AsyncIterable<string>（流式文本增量）。
   * @param {{execute:(action:object,ctx:{signal:AbortSignal})=>Promise<any>}} opts.actuator
   * @param {()=>Promise<any>} [opts.frameProvider] 可选；抓取一帧给 decider。
   * @param {Partial<typeof DEFAULT_CONFIG>} [opts.config]
   * @param {()=>number} [opts.now]
   */
  constructor({ decide, actuator, frameProvider = null, reflect = null, guard = null, instantHint = null, config = {}, now = Date.now } = {}) {
    if (typeof decide !== 'function') throw new Error('decide is required')
    if (!actuator || typeof actuator.execute !== 'function') throw new Error('actuator.execute is required')
    this.config = { ...DEFAULT_CONFIG, ...config }
    this._decideFn = decide
    this._actuator = actuator
    this._frameProvider = frameProvider
    this._reflectFn = typeof reflect === 'function' ? reflect : null
    this._guardFn = typeof guard === 'function' ? guard : null
    this._instantHintFn = typeof instantHint === 'function' ? instantHint : null
    this._now = now
    this._emitter = new EventEmitter()
    this._idleWaiters = []
    this._runGen = 0
    this._run = null
    this._pendingConfirm = null
    this._paused = null
    this._partialSeen = ''
    this._partialSeenAt = 0
    this._committedPartial = ''
    this._lastPartialCommitAt = 0
    this._lastEarly = null
    this.state = 'idle'
    this.goal = ''
    this.reply = ''
    this.error = null
    this.actions = []
    this.history = []
    this.frame = null
  }

  /* ------------------------------ events ------------------------------ */
  on(fn) { this._emitter.on('event', fn); return () => this._emitter.off('event', fn) }
  _emit(ev) { try { this._emitter.emit('event', ev) } catch { /* listener errors never break the loop */ } }
  _setState(state) { if (this.state === state) return; this.state = state; this._emit({ kind: 'state', state }) }

  snapshot() {
    return {
      state: this.state,
      goal: this.goal,
      reply: this.reply,
      error: this.error,
      actions: this.actions.slice(-30),
      pendingConfirm: this._pendingConfirm ? this._pendingConfirm.text : null,
      paused: Boolean(this._paused),
      frame: this.frame ? { width: this.frame.width ?? null, height: this.frame.height ?? null, ts: this.frame.ts ?? 0 } : null,
      history: this.history.slice(-8).map((h) => ({ text: h.text, reply: h.reply })),
      config: { ...this.config },
    }
  }

  /* ------------------------------ public ------------------------------ */
  /** 提交新任务；执行中再提交等价于 steer（保留已完成步骤 + 新要求）。 */
  submitText(text) {
    const t = String(text ?? '').trim()
    if (!t) return Promise.resolve()
    if (this._run) return this.steer(t)
    return this._start(t, { early: false })
  }

  /** 强制转向：取消当前决策/未执行动作，把旧目标与新说法合并后重跑。 */
  steer(text) {
    const t = String(text ?? '').trim()
    if (!t) return Promise.resolve()
    const prev = this.goal
    const run = this._run
    if (run) run.controller.abort()
    this._settleConfirm(false)
    const combined = prev && prev !== t ? `${prev}\n用户补充/纠正：${t}` : t
    return this._start(combined, { early: false })
  }

  /** ASR 部分结果：满足门槛/节奏后提前执行（early run）。
   *  - 更长的延续（前缀增长）不重启正在进行的提前决策，只更新目标，等 final 无缝接管；
   *  - 内容分叉/修正才 abort 重跑；正式任务进行中则 steer。 */
  pushPartial(text) {
    const t = String(text ?? '').trim()
    if (!t || t === this._committedPartial) return
    if (this.state === 'confirming') return
    const cfg = this.config
    const now = this._now()
    const interval = cfg.partialCommitMinIntervalMs || 0
    const minChars = Math.max(cfg.minPartialChars || 0, cfg.earlyMinChars || 0)
    if (t.length < minChars) return
    if (cfg.earlyActionPattern) {
      try { if (!new RegExp(cfg.earlyActionPattern, 'i').test(t)) return } catch { /* ignore bad pattern */ }
    }
    const norm = normalizeSpeech
    const run = this._run
    if (run && run.early) {
      const prev = norm(this.goal)
      const next = norm(t)
      if (next !== prev) {
        if (next.startsWith(prev)) {
          this.goal = t
          this._committedPartial = t
          this._lastPartialCommitAt = now
          this._emit({ kind: 'partial_extend', text: t })
          return
        }
        if (prev.startsWith(next)) {
          this._committedPartial = t
          this._lastPartialCommitAt = now
          return
        }
      }
    }
    if (t !== this._partialSeen) {
      this._partialSeen = t
      this._partialSeenAt = now
      const immediate = cfg.partialStableMs <= 0
      const pulse = interval > 0 && now - this._lastPartialCommitAt >= interval
      if (!immediate && !pulse) return
    } else {
      const stable = now - this._partialSeenAt >= cfg.partialStableMs
      const pulse = interval > 0 && now - this._lastPartialCommitAt >= interval
      if (!stable && !pulse) return
    }
    this._committedPartial = t
    this._lastPartialCommitAt = now
    if (!run && this._lastEarly) {
      const prevEarly = normalizeSpeech(this._lastEarly.goal)
      const nextEarly = normalizeSpeech(t)
      if (now - this._lastEarly.at <= 5000 && nextEarly.startsWith(prevEarly)) {
        this.goal = t
        this._lastEarly.goal = t
        this._emit({ kind: 'partial_extend', text: t })
        return
      }
      this._lastEarly = null
    }
    this._emit({ kind: 'partial_commit', text: t })
    if (!run) { void this._start(t, { early: true }); return }
    if (run.early) {
      // 内容分叉/修正：abort 后按新说法重跑（不追加“用户补充”）
      run.controller.abort()
      this._settleConfirm(false)
      void this._start(t, { early: true })
    } else {
      // 正式任务执行中出现新的稳定语音 → 转向
      void this.steer(t)
    }
  }

  /** ASR 最终结果：若 early run 已经覆盖同一句话则无缝接管为正式目标，否则重跑/转向。 */
  pushFinal(text) {
    const t = String(text ?? '').trim()
    this._partialSeen = ''
    this._committedPartial = ''
    if (!t) return Promise.resolve()
    this._emit({ kind: 'final', text: t })
    const run = this._run
    if (!run && this._lastEarly) {
      const a = normalizeSpeech(t)
      const b = normalizeSpeech(this._lastEarly.goal)
      const recent = this._now() - this._lastEarly.at <= 5000
      this._lastEarly = null
      if (recent && (a.startsWith(b) || b.startsWith(a))) {
        this.goal = t
        this._emit({ kind: 'final_adopt', text: t })
        return Promise.resolve()
      }
    }
    if (run) {
      if (run.early) {
        const a = normalizeSpeech(t)
        const b = normalizeSpeech(this.goal)
        if (a === b || a.startsWith(b) || b.startsWith(a)) {
          // 让 early run 继续，仅更新正式目标；之后不再按 early 替换
          this.goal = t
          run.early = false
          return run.done
        }
        run.controller.abort()
        this._settleConfirm(false)
        return this._start(t, { early: false })
      }
      if (t === this.goal || this.goal.includes(t)) return run.done
      return this.steer(t)
    }
    return this._start(t, { early: false })
  }

  /** 急停：中止决策流、未执行动作与待确认项，回到 idle。 */
  stop(reason = 'stopped') {
    const active = this._run || this._pendingConfirm || this.state !== 'idle'
    if (!active) return
    this._runGen++
    const run = this._run
    this._run = null
    if (run) run.controller.abort()
    this._settleConfirm(false)
    this._paused = null
    this._partialSeen = ''
    this._committedPartial = ''
    this._setState('idle')
    this._emit({ kind: 'stopped', reason })
    this._notifyIdle()
  }

  approve(ok) { this._settleConfirm(Boolean(ok)) }

  /** 用户接管/暂停：中止当前决策流与未执行动作，保存目标与已完成动作，等待 resume()/新任务。 */
  pause(reason = 'takeover') {
    if (!this._run && !this._pendingConfirm && this.state === 'idle') return false
    const snapshot = {
      goal: this.goal,
      actions: this.actions.slice(-16),
      reply: this.reply,
      reason,
    }
    this._runGen++
    const run = this._run
    this._run = null
    if (run) run.controller.abort()
    this._settleConfirm(false)
    this._lastEarly = null
    this._partialSeen = ''
    this._committedPartial = ''
    this._paused = snapshot
    this._setState('paused')
    this._emit({ kind: 'paused', reason })
    return true
  }

  /** 从暂停恢复：带着原目标、已完成动作说明与最新截图重新决策（换新 run；不重放已做动作）。 */
  resume() {
    if (this.state !== 'paused' || !this._paused) return Promise.resolve()
    const snap = this._paused
    this._paused = null
    const done = snap.actions.map((a) => JSON.stringify(a)).join('; ')
    const text = `${snap.goal}\n用户已手动接管过电脑，现在让你继续完成剩余步骤。此前已执行的动作：${done || '(无)'}\n请基于最新截图继续；全部完成输出 done，需要再看一轮输出 look。`
    return this._start(text, { early: false })
  }

  whenIdle() {
    if (this.state === 'idle' && !this._run) return Promise.resolve()
    return new Promise((resolve) => this._idleWaiters.push(resolve))
  }

  dispose() {
    this.stop('disposed')
    this._emitter.removeAllListeners()
  }

  /* ------------------------------ internals ------------------------------ */
  _settleConfirm(ok) {
    const pending = this._pendingConfirm
    if (pending) pending.finish(ok)
  }

  _notifyIdle() {
    if (this.state !== 'idle' || this._run) return
    const waiters = this._idleWaiters.splice(0)
    for (const w of waiters) w()
  }

  _start(text, { early = false } = {}) {
    const runId = ++this._runGen
    const controller = new AbortController()
    const run = { id: runId, controller, early, done: null }
    this._lastEarly = null
    this._paused = null
    this._run = run
    this.goal = text
    this.error = null
    this.actions = []
    this.reply = ''
    this._settleConfirm(false)
    this._setState('deciding')
    const done = this._executeRun(text, runId, controller.signal, early)
      .then((value) => {
        if (runId === this._runGen && early && !controller.signal.aborted) {
          this._lastEarly = { goal: this.goal, at: this._now() }
        }
        return value
      })
      .catch((err) => {
        if (runId !== this._runGen) return
        if (controller.signal.aborted) return
        this.error = String(err?.message ?? err)
        this._emit({ kind: 'error', message: this.error })
      })
      .finally(() => {
        if (runId !== this._runGen) return
        if (this._run === run) this._run = null
        this._setState('idle')
        this._notifyIdle()
      })
    run.done = done
    return done
  }

  async _executeRun(text, runId, signal, early = false) {
    const maxRounds = early ? 1 : Math.max(1, this.config.maxVisualSteps || 1)
    let frame = null
    const capture = async (extra) => {
      if (!this._frameProvider) return
      try {
        const fresh = await this._frameProvider()
        if (fresh) {
          this.frame = fresh
          frame = fresh
          this._emit({ kind: 'frame', width: fresh.width ?? null, height: fresh.height ?? null, ts: fresh.ts ?? 0, ...(extra || {}) })
        }
      } catch (err) {
        this._emit({ kind: 'log', message: `capture frame failed: ${String(err?.message ?? err)}` })
      }
    }
    let emittedDone = false
    let lastNote = ''
    let round = 0
    while (round < maxRounds) {
      round++
      // 宿主的即时指令（窗口控制 / 鼠标锚点 / 本地应用启动）不需要截图：跳过抓帧，省掉 100–300ms。
      let localInstant = false
      try { localInstant = Boolean(this._instantHintFn && this._instantHintFn(text)) } catch { localInstant = false }
      if (!localInstant) await capture(round > 1 ? { round } : undefined)
      if (signal.aborted || runId !== this._runGen) return
      const parser = new StreamingActionParser()
      let stream
      try {
        stream = await this._decideFn({
          text,
          frame,
          history: this.history.slice(-6),
          round,
          actions: this.actions.slice(-16),
          note: lastNote,
        }, { signal })
      } catch (err) {
        if (signal.aborted) return
        throw err
      }
      if (signal.aborted) return

      let finished = false
      let lookNote = null
      let count = 0
      const apply = async (action) => {
        if (signal.aborted) return true
        if (action.kind === 'look') {
          lookNote = action.text || ''
          finished = true
          return true
        }
        count++
        const stop = await this._runAction(action, signal)
        if (stop) {
          finished = true
          if (action.kind === 'done' || action.kind === 'confirm') emittedDone = true
        }
        if (count >= this.config.maxActionsPerRun) finished = true
        return finished
      }
      const consume = async (delta) => {
        if (!delta) return
        this._emit({ kind: 'delta', text: delta })
        for (const action of parser.push(delta)) {
          const stop = await apply(action)
          if (stop) { finished = true; return }
        }
      }

      if (typeof stream === 'string') {
        await consume(stream)
      } else if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
        for await (const chunk of stream) {
          if (signal.aborted) return
          const delta = typeof chunk === 'string' ? chunk : (chunk?.text ?? '')
          await consume(delta)
          if (finished) break
        }
      } else if (stream && typeof stream[Symbol.iterator] === 'function') {
        for (const chunk of stream) {
          if (signal.aborted) return
          const delta = typeof chunk === 'string' ? chunk : (chunk?.text ?? '')
          await consume(delta)
          if (finished) break
        }
      } else if (stream != null) {
        await consume(String(stream))
      }

      if (!finished && !signal.aborted) {
        for (const action of parser.flush()) {
          const stop = await apply(action)
          if (stop) break
        }
      }
      if (signal.aborted) return
      if (lookNote !== null && !early && round < maxRounds) {
        lastNote = lookNote
        this._emit({ kind: 'observe', round: round + 1, note: lookNote })
        continue
      }
      if (lookNote !== null) this._emit({ kind: 'observe_limit', note: lookNote, round })
      break
    }
    if (signal.aborted) return
    // ---------- 完成自审（双脑的 planner/reflector 侧）：仅正式任务、执行过动作时做一次 ----------
    if (!early && this._reflectFn && this.config.maxReflections > 0 && this.actions.length > 0 && runId === this._runGen) {
      try {
        let rframe = this.frame
        if (this._frameProvider) {
          try {
            const fresh = await this._frameProvider()
            if (fresh) {
              this.frame = fresh
              rframe = fresh
              this._emit({ kind: 'frame', width: fresh.width ?? null, height: fresh.height ?? null, ts: fresh.ts ?? 0, reflect: true })
            }
          } catch { /* keep previous frame */ }
        }
        if (signal.aborted || runId !== this._runGen) return
        this._emit({ kind: 'reflect_start' })
        const rTimeout = this.config.reflectTimeoutMs || 0
        let rTimer = null
        let rCtrl = null
        let onParentAbort = null
        let rSignal = signal
        if (rTimeout > 0) {
          rCtrl = new AbortController()
          rSignal = rCtrl.signal
          onParentAbort = () => { try { rCtrl.abort() } catch {} }
          signal.addEventListener('abort', onParentAbort, { once: true })
          rTimer = setTimeout(() => { try { rCtrl.abort() } catch {} }, rTimeout)
        }
        let verdictRaw = ''
        try {
          verdictRaw = await this._reflectFn({
            text,
            reply: this.reply,
            actions: this.actions.slice(-16),
            frame: rframe,
            history: this.history.slice(-6),
          }, { signal: rSignal })
        } finally {
          if (rTimer) clearTimeout(rTimer)
          if (onParentAbort) signal.removeEventListener('abort', onParentAbort)
        }
        if (signal.aborted || runId !== this._runGen) return
        const verdict = String(verdictRaw ?? '').trim()
        const timedOut = Boolean(rCtrl && rCtrl.signal.aborted && !signal.aborted)
        this._emit({ kind: 'reflect', text: timedOut ? '(超时，跳过自审)' : verdict.slice(0, 500) })
        if (!timedOut && verdict && !/^(ok|done|通过|完成|已确认|无需修正|不用修正)[。.!！\s]*$/i.test(verdict)) {
          const rp = new StreamingActionParser()
          const acts = [...rp.push(verdict + '\n'), ...rp.flush()]
          let fixed = 0
          for (const action of acts) {
            if (signal.aborted) break
            if (action.kind === 'done') break
            const stop = await this._runAction(action, signal)
            fixed++
            if (stop) break
          }
          if (fixed > 0) this._emit({ kind: 'reflect_fix', count: fixed })
        }
      } catch (err) {
        if (signal.aborted) return
        this._emit({ kind: 'log', message: '完成自审失败: ' + String(err?.message ?? err) })
      }
    }
    if (signal.aborted) return
    this.history.push({ text, reply: this.reply, ts: this._now() })
    if (!emittedDone) this._emit({ kind: 'done', text: this.reply || '', early: Boolean(early) })
  }

  async _runAction(action, signal) {
    if (signal.aborted) return true
    switch (action.kind) {
      case 'say':
        this.reply = action.text
        this._emit({ kind: 'reply', text: action.text })
        return false
      case 'done':
        if (action.text) { this.reply = action.text; this._emit({ kind: 'reply', text: action.text }) }
        this._emit({ kind: 'done', text: this.reply || '', early: Boolean(this._run && this._run.early) })
        return true
      case 'confirm': {
        this._setState('confirming')
        const ok = await this._waitConfirm(action.text, signal)
        if (signal.aborted) return true
        if (!ok) {
          this.reply = '已取消'
          this._emit({ kind: 'reply', text: this.reply })
          this._emit({ kind: 'done', text: this.reply, cancelled: true })
          return true
        }
        this._setState('acting')
        return false
      }
      case 'wait':
        this._setState('acting')
        await abortableSleep(Math.min(Math.max(0, action.ms), 10000), signal)
        return signal.aborted
      default: {
        // 本地安全门禁：宿主注入的 guard 可在动作执行前检查目标（例如 UIA 读到的按钮名称）。
        // 命中高危时强制走一次用户确认；用户允许后只在本次动作对象上附加 safetyApproved 标记。
        // 屏幕叠加标注（point/circle/arrow/label/clear）只是展示，不经过安全门禁
        if (this._guardFn && action.kind !== 'overlay') {
          let verdict = null
          try {
            const aborted = new Promise((resolve) => {
              if (signal.aborted) { resolve(null); return }
              signal.addEventListener('abort', () => resolve(null), { once: true })
            })
            verdict = await Promise.race([
              Promise.resolve()
                .then(() => this._guardFn(action, { signal }))
                .catch((err) => {
                  if (!signal.aborted) this._emit({ kind: 'log', message: '安全检测失败（放行）: ' + String(err?.message ?? err) })
                  return null
                }),
              aborted,
            ])
          } catch (err) {
            this._emit({ kind: 'log', message: '安全检测异常（放行）: ' + String(err?.message ?? err) })
          }
          if (signal.aborted) return true
          if (verdict && verdict.risky) {
            this._setState('confirming')
            const text = verdict.text || `检测到高危操作：${verdict.label || '目标'}。确认执行吗？`
            const ok = await this._waitConfirm(text, signal)
            if (signal.aborted) return true
            if (!ok) {
              this.reply = verdict.cancelledText || '已取消'
              this._emit({ kind: 'reply', text: this.reply })
              this._emit({ kind: 'done', text: this.reply, cancelled: true })
              return true
            }
            action = { ...action, safetyApproved: true }
            this._emit({ kind: 'safety_approved', label: verdict.label || '', action: action.kind })
            this._setState('acting')
          }
        }
        this._setState('acting')
        this.actions.push(action)
        this._emit({ kind: 'action', action })
        try {
          await this._actuator.execute(action, { signal })
        } catch (err) {
          if (signal.aborted) return true
          throw err
        }
        if (signal.aborted) return true
        this._emit({ kind: 'action_done', action })
        return false
      }
    }
  }

  _waitConfirm(text, signal) {
    return new Promise((resolve) => {
      let settled = false
      const finish = (ok) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        if (this._pendingConfirm && this._pendingConfirm.finish === finish) this._pendingConfirm = null
        resolve(ok)
      }
      const timer = this.config.confirmTimeoutMs > 0 ? setTimeout(() => finish(false), this.config.confirmTimeoutMs) : null
      const onAbort = () => finish(false)
      signal.addEventListener('abort', onAbort, { once: true })
      this._pendingConfirm = { text, finish }
      this._emit({ kind: 'confirm', text })
    })
  }
}

export { abortableSleep }
