// Client 渲染冒烟测试：不启动浏览器，用极简 React 渲染器执行 FlowPill()，
// 检查设置面板的结构与点击后发出的 /skydive-flow RPC。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const src = readFileSync(join(here, '..', 'client.js'), 'utf8')

function makeReact() {
  // client.js 在 factory 里解构了 useState，所以这里必须给出稳定的函数，靠内部队列切换每次渲染的值。
  const hookState = { values: [], i: 0 }
  const React = {
    createElement(tag, props, ...children) {
      const flat = children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true)
      return { tag, props: props || {}, children: flat }
    },
    useState(init) {
      const idx = hookState.i++
      return [idx < hookState.values.length ? hookState.values[idx] : init, () => {}]
    },
    useEffect() {},
    useRef(v) { return { current: v } },
    __hooks(values) { hookState.values = values; hookState.i = 0 },
  }
  return React
}

function load(React, rpcReply) {
  let spec = null
  const window = { __ModuleLoader__: { load(s) { spec = s } } }
  new Function('window', src)(window)
  assert.ok(spec, 'client.js should register a module')
  const calls = []
  const mod = spec.factory((name) => {
    if (name === 'react') return React
    throw new Error('unexpected require: ' + name)
  })
  let component = null
  const ctx = {
    connection: {
      rpc: {
        call: async (path, method, payload) => {
          calls.push({ path, method, payload })
          return { ok: true, value: rpcReply(method, payload) }
        },
      },
    },
    slots: {
      inject(_name, cb) { cb() },
      register(_opts, comp) { component = comp; return () => {} },
    },
  }
  mod.apply(ctx)
  assert.equal(typeof component, 'function', 'FlowPill component registered')
  return { component, calls }
}

function render(component, React, hookValues) {
  React.__hooks(hookValues)
  return component()
}

function text(node) {
  if (node === null || node === undefined) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  return (node.children || []).map(text).join('')
}

function findAll(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (pred(node)) out.push(node)
  for (const c of node.children || []) findAll(c, pred, out)
  return out
}

const snap = (over = {}) => ({
  state: 'idle', goal: '', reply: '', actions: [], events: [], pendingConfirm: null,
  version: '0.1.0', sidecar: { available: true, running: true }, model: { provider: 'p', model: 'm' },
  listening: false, frames: { streamed: 0, lastTs: 0 },
  settings: { tts: true, partialAsr: true, reflect: false, safetyGate: true, bargeIn: true, floatingBar: true, maxVisualSteps: 4, earlyMinChars: 12 },
  ...over,
})

test('closed capsule: renders the pill with state label and no card', () => {
  const React = makeReact()
  const { component } = load(React, () => snap())
  const tree = render(component, React, [snap(), false, '', false, ''])
  assert.equal(tree.tag, 'div')
  assert.equal(tree.children.length, 1)
  assert.equal(tree.children[0].tag, 'button')
  const t = text(tree)
  assert.match(t, /Skydive Flow/)
  assert.match(t, /待命/)
  assert.equal(findAll(tree, (n) => n.tag === 'details').length, 0)
})

test('open capsule: settings panel has 6 toggles, 2 steppers, and current values', () => {
  const React = makeReact()
  const { component } = load(React, () => snap())
  const tree = render(component, React, [snap(), true, '', false, ''])
  const details = findAll(tree, (n) => n.tag === 'details')
  assert.equal(details.length, 1)
  const panel = details[0]
  const t = text(panel)
  assert.match(t, /设置/)
  assert.match(t, /语音播报/)
  assert.match(t, /流式识别/)
  assert.match(t, /高危操作需确认/)
  assert.match(t, /完成后自审/)
  assert.match(t, /播报时可直接说话打断/)
  assert.match(t, /显示左上角黑色悬浮条/)
  assert.match(t, /视觉轮数上限/)
  assert.match(t, /提前执行最少字数/)
  const boxes = findAll(panel, (n) => n.tag === 'input' && n.props.type === 'checkbox')
  assert.equal(boxes.length, 6)
  assert.deepEqual(boxes.map((b) => b.props.checked), [true, true, true, false, true, true])
  const numbers = findAll(panel, (n) => n.tag === 'span').map(text)
  assert.ok(numbers.includes('4'), 'shows maxVisualSteps current value')
  assert.ok(numbers.includes('12'), 'shows earlyMinChars current value')
  const dots = findAll(panel, (n) => n.tag === 'button')
  assert.equal(dots.length, 4, 'two steppers x two buttons')
  assert.ok(dots.every((b) => b.props.disabled === false))
})

test('settings controls send set-settings RPCs with boolean / clamped numeric values', async () => {
  const React = makeReact()
  let reply = snap()
  const { component, calls } = load(React, (_method, payload) => {
    if (payload?.set) {
      reply = snap({ settings: { ...reply.settings, ...payload.set } })
    }
    return reply
  })
  // 1) toggle reflect on
  let tree = render(component, React, [reply, true, '', false, ''])
  let panel = findAll(tree, (n) => n.tag === 'details')[0]
  let boxes = findAll(panel, (n) => n.tag === 'input' && n.props.type === 'checkbox')
  boxes[3].props.onChange({ target: { checked: true } })
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(calls.at(-1), { path: '/skydive-flow', method: 'set-settings', payload: { set: { reflect: true } } })

  // 2) steppers: + on maxVisualSteps -> 5 ; + on earlyMinChars -> 13
  tree = render(component, React, [reply, true, '', false, ''])
  panel = findAll(tree, (n) => n.tag === 'details')[0]
  let buttons = findAll(panel, (n) => n.tag === 'button')
  assert.equal(text(buttons[0]), '−')
  assert.equal(text(buttons[1]), '+')
  buttons[1].props.onClick()
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(calls.at(-1).payload, { set: { maxVisualSteps: 5 } })
  tree = render(component, React, [reply, true, '', false, ''])
  panel = findAll(tree, (n) => n.tag === 'details')[0]
  buttons = findAll(panel, (n) => n.tag === 'button')
  buttons[3].props.onClick()
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(calls.at(-1).payload, { set: { earlyMinChars: 13 } })

  // 3) tts off
  tree = render(component, React, [reply, true, '', false, ''])
  panel = findAll(tree, (n) => n.tag === 'details')[0]
  boxes = findAll(panel, (n) => n.tag === 'input' && n.props.type === 'checkbox')
  boxes[0].props.onChange({ target: { checked: false } })
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(calls.at(-1).payload, { set: { tts: false } })

  // 4) bargeIn off
  tree = render(component, React, [reply, true, '', false, ''])
  panel = findAll(tree, (n) => n.tag === 'details')[0]
  boxes = findAll(panel, (n) => n.tag === 'input' && n.props.type === 'checkbox')
  boxes[4].props.onChange({ target: { checked: false } })
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(calls.at(-1).payload, { set: { bargeIn: false } })

  // 5) floatingBar off (hide the top-left black capsule)
  tree = render(component, React, [reply, true, '', false, ''])
  panel = findAll(tree, (n) => n.tag === 'details')[0]
  boxes = findAll(panel, (n) => n.tag === 'input' && n.props.type === 'checkbox')
  boxes[5].props.onChange({ target: { checked: false } })
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(calls.at(-1).payload, { set: { floatingBar: false } })
})

test('stepper buttons disable at bounds (min 1 for visual steps, min 4 for early chars)', () => {
  const React = makeReact()
  const { component } = load(React, () => snap())
  const low = snap({ settings: { ...snap().settings, maxVisualSteps: 1, earlyMinChars: 4 } })
  let tree = render(component, React, [low, true, '', false, ''])
  let buttons = findAll(findAll(tree, (n) => n.tag === 'details')[0], (n) => n.tag === 'button')
  assert.equal(buttons[0].props.disabled, true, '− disabled at min for maxVisualSteps')
  assert.equal(buttons[1].props.disabled, false)
  assert.equal(buttons[2].props.disabled, true, '− disabled at min for earlyMinChars')
  const high = snap({ settings: { ...snap().settings, maxVisualSteps: 8, earlyMinChars: 30 } })
  tree = render(component, React, [high, true, '', false, ''])
  buttons = findAll(findAll(tree, (n) => n.tag === 'details')[0], (n) => n.tag === 'button')
  assert.equal(buttons[1].props.disabled, true, '+ disabled at max for maxVisualSteps')
  assert.equal(buttons[3].props.disabled, true, '+ disabled at max for earlyMinChars')
})

test('missing settings (old host) does not crash the panel', () => {
  const React = makeReact()
  const { component } = load(React, () => snap())
  const old = { ...snap(), settings: undefined }
  const tree = render(component, React, [old, true, '', false, ''])
  const panel = findAll(tree, (n) => n.tag === 'details')[0]
  assert.ok(panel, 'settings section still renders')
  const boxes = findAll(panel, (n) => n.tag === 'input' && n.props.type === 'checkbox')
  assert.deepEqual(boxes.map((b) => b.props.checked), [false, false, false, false, false, false])
})
