import test from 'node:test'
import assert from 'node:assert/strict'
import { SkydiveFlow, StreamingActionParser, parseActionLine, assessRisk, looksLikeMessageInput, RISK_WORDS, buildInstantPlan, extractAppLaunchQuery, pickAppShortcut, classifyConfirmReply, isStopCommand, stripWakeWord, looksLikeActionRequest, looksLikeCompletionClaim } from '../engine.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, timeoutMs = 1500) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (fn()) return true
    await sleep(5)
  }
  throw new Error('waitFor timed out: ' + String(fn))
}
function fakeActuator() {
  const calls = []
  return {
    calls,
    async execute(action, { signal } = {}) {
      calls.push(action)
      if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    },
  }
}

test('parseActionLine: DSL verbs, tolerance and rejection', () => {
  assert.deepEqual(parseActionLine('click 100 200'), { kind: 'click', x: 100, y: 200, button: 'left', count: 1 })
  assert.deepEqual(parseActionLine('- click right 10 20'), { kind: 'click', x: 10, y: 20, button: 'right', count: 1 })
  assert.deepEqual(parseActionLine('`doubleclick 5 6`'), { kind: 'click', x: 5, y: 6, button: 'left', count: 2 })
  assert.deepEqual(parseActionLine('move 1 2'), { kind: 'move', x: 1, y: 2 })
  assert.deepEqual(parseActionLine('type 你好，world'), { kind: 'type', text: '你好，world' })
  assert.deepEqual(parseActionLine('key Ctrl+Shift+S'), { kind: 'key', combo: ['ctrl', 'shift', 's'] })
  assert.deepEqual(parseActionLine('scroll -3 5'), { kind: 'scroll', dx: -3, dy: 5 })
  assert.deepEqual(parseActionLine('wait 250'), { kind: 'wait', ms: 250 })
  assert.deepEqual(parseActionLine('say 好的'), { kind: 'say', text: '好的' })
  assert.deepEqual(parseActionLine('confirm 要删除吗？'), { kind: 'confirm', text: '要删除吗？' })
  assert.deepEqual(parseActionLine('done 已完成'), { kind: 'done', text: '已完成' })
  assert.deepEqual(parseActionLine('look 点中了没'), { kind: 'look', text: '点中了没' })
  assert.deepEqual(parseActionLine('see 再看看'), { kind: 'look', text: '再看看' })
  assert.equal(parseActionLine(''), null)
  assert.equal(parseActionLine('  # comment'), null)
  assert.equal(parseActionLine('click 1'), null)
  assert.equal(parseActionLine('click abc def'), null)
  assert.equal(parseActionLine('click 1482 19'), null) // out of 0..1000 is rejected
  assert.deepEqual(parseActionLine('click x=148 y=19 button=right count=2 done'), { kind: 'click', x: 148, y: 19, button: 'right', count: 2 })
  assert.equal(parseActionLine('blah blah'), null)
})

test('StreamingActionParser: actions surface as soon as a line completes', () => {
  const p = new StreamingActionParser()
  assert.deepEqual(p.push('cli'), [])
  assert.deepEqual(p.push('ck 10 20\ntyp'), [{ kind: 'click', x: 10, y: 20, button: 'left', count: 1 }])
  assert.deepEqual(p.push('e hi\ndone'), [{ kind: 'type', text: 'hi' }])
  assert.deepEqual(p.flush(), [{ kind: 'done', text: '' }])
  assert.equal(p.pending(), '')
})

test('executes actions before the decider stream has finished', async () => {
  let release
  const gate = new Promise((r) => { release = r })
  const actuator = fakeActuator()
  const flow = new SkydiveFlow({
    actuator,
    async *decide() {
      yield 'click 500 500\n'
      await gate
      yield 'say 点好了\ndone\n'
    },
  })
  const done = flow.submitText('点一下屏幕中间')
  await waitFor(() => actuator.calls.length === 1)
  assert.equal(flow.state, 'acting')
  release()
  await done
  assert.equal(flow.state, 'idle')
  assert.deepEqual(actuator.calls, [{ kind: 'click', x: 500, y: 500, button: 'left', count: 1 }])
  assert.equal(flow.reply, '点好了')
})

test('steer aborts the in-flight decision and merges old goal with the correction', async () => {
  const seen = []
  let firstStarted = false
  const actuator = fakeActuator()
  const flow = new SkydiveFlow({
    actuator,
    async *decide(ctx, { signal }) {
      seen.push(ctx.text)
      if (seen.length === 1) {
        firstStarted = true
        yield 'wait 60000\n'
        return
      }
      yield 'click 10 10\ndone\n'
    },
  })
  const first = flow.submitText('打开设置')
  try {
    await waitFor(() => firstStarted)
    await waitFor(() => flow.state === 'acting')
    const second = flow.steer('不对，改成打开浏览器')
    await second
    await flow.whenIdle()
    const done = await Promise.allSettled([first, second])
    assert.equal(done.length, 2)
    assert.equal(seen.length, 2)
    assert.match(seen[1], /打开设置/)
    assert.match(seen[1], /用户补充\/纠正：不对，改成打开浏览器/)
    assert.equal(flow.state, 'idle')
    assert.deepEqual(actuator.calls, [{ kind: 'click', x: 10, y: 10, button: 'left', count: 1 }])
  } finally {
    flow.stop()
    await flow.whenIdle()
  }
})

test('stop cancels everything and leaves no pending work', async () => {
  let started = false
  const actuator = fakeActuator()
  const flow = new SkydiveFlow({
    actuator,
    async *decide(_ctx, { signal }) {
      started = true
      yield 'wait 60000\n'
      while (!signal.aborted) await sleep(10)
      // even if a bad decider keeps emitting after abort, engine must not act
      yield 'click 1 1\n'
    },
  })
  const p = flow.submitText('做一个很长的任务')
  await waitFor(() => started)
  flow.stop()
  await p
  await flow.whenIdle()
  assert.equal(flow.state, 'idle')
  assert.equal(actuator.calls.length, 0)
  assert.equal(flow.snapshot().pendingConfirm, null)
})

test('confirm gates risky actions until approved (and cancels on deny)', async () => {
  const actuator = fakeActuator()
  const flow = new SkydiveFlow({
    actuator,
    config: { confirmTimeoutMs: 5000 },
    async *decide() {
      yield 'confirm 真的要删除吗？\nclick 200 300\ndone\n'
    },
  })
  let confirmSeen = ''
  const log = []
  flow.on((ev) => log.push(ev.kind))
  const p = flow.submitText('删除文件')
  await waitFor(() => flow.snapshot().pendingConfirm !== null)
  confirmSeen = flow.snapshot().pendingConfirm
  assert.equal(flow.state, 'confirming')
  assert.equal(actuator.calls.length, 0)
  flow.approve(true)
  await p
  await flow.whenIdle()
  assert.equal(confirmSeen, '真的要删除吗？')
  assert.deepEqual(actuator.calls, [{ kind: 'click', x: 200, y: 300, button: 'left', count: 1 }])
  assert.ok(log.includes('confirm') && log.includes('action') && log.includes('done'))

  // deny path
  actuator.calls.length = 0
  const flow2 = new SkydiveFlow({
    actuator,
    config: { confirmTimeoutMs: 5000 },
    async *decide() { yield 'confirm 继续？\nclick 1 1\ndone\n' },
  })
  const p2 = flow2.submitText('危险任务')
  await waitFor(() => flow2.snapshot().pendingConfirm !== null)
  flow2.approve(false)
  await p2
  await flow2.whenIdle()
  assert.equal(actuator.calls.length, 0)
  assert.equal(flow2.reply, '已取消')
})

test('partial: thresholds gate early runs, growing partials extend without restart, divergent partials replace', async () => {
  const seen = []
  const gates = []
  const actuator = fakeActuator()
  const flow = new SkydiveFlow({
    actuator,
    config: { partialStableMs: 0, minPartialChars: 4, earlyMinChars: 6, earlyActionPattern: '打开|取消' },
    async *decide({ text }) {
      seen.push(text)
      let release
      const gate = new Promise((r) => { release = r })
      gates.push(release)
      yield 'wait 60000\n'
      await gate
    },
  })
  const events = []
  flow.on((e) => events.push(e.kind))
  flow.pushPartial('打开记事本') // 5 chars < earlyMinChars 6 → ignored
  await sleep(20)
  assert.equal(seen.length, 0)
  flow.pushPartial('打开记事本并输入')
  await waitFor(() => seen.length === 1)
  assert.equal(seen[0], '打开记事本并输入')
  // growing partial: no restart, just remember the longer target
  flow.pushPartial('打开记事本并输入你好')
  await sleep(30)
  assert.equal(seen.length, 1)
  assert.equal(flow.goal, '打开记事本并输入你好')
  assert.ok(events.includes('partial_extend'))
  // divergent partial: replaces the early run without appending "用户补充"
  flow.pushPartial('取消刚才，打开浏览器')
  await waitFor(() => seen.length === 2)
  assert.equal(seen[1], '取消刚才，打开浏览器')
  assert.ok(!seen[1].includes('用户补充/纠正'))
  // final extends the current early goal: keeps the same run, no third decision
  const p = flow.pushFinal('取消刚才，打开浏览器啊')
  await sleep(30)
  assert.equal(seen.length, 2)
  assert.equal(flow.goal, '取消刚才，打开浏览器啊')
  flow.stop()
  await p.catch(() => {})
  await flow.whenIdle()
})

test('partialCommitMinIntervalMs lets changed partials commit on a pulse', async () => {
  let now = 100000
  const seen = []
  const flow = new SkydiveFlow({
    actuator: fakeActuator(),
    now: () => now,
    config: { partialStableMs: 350, partialCommitMinIntervalMs: 800, minPartialChars: 4 },
    async *decide({ text }) {
      seen.push(text)
      yield 'wait 60000\n'
    },
  })
  try {
    flow.pushPartial('打开设置')
    await waitFor(() => seen.length === 1)
    flow.pushPartial('把鼠标移到右边') // divergent content, not an extension
    await sleep(20)
    assert.equal(seen.length, 1) // 距上次提交不足 800ms
    now += 900
    flow.pushPartial('把鼠标移到右边') // stable now → commits via pulse/stable
    await waitFor(() => seen.length === 2)
    assert.equal(seen[1], '把鼠标移到右边')
    assert.ok(!seen[1].includes('用户补充/纠正'))
  } finally {
    flow.stop()
    await flow.whenIdle()
  }
})

test('final arriving after a completed early run is adopted without re-running (no duplicate actions)', async () => {
  let calls = 0
  let said = 0
  const flow = new SkydiveFlow({
    actuator: fakeActuator(),
    config: { partialStableMs: 0 },
    async *decide() { calls++; said++; yield 'say 好了\ndone\n' },
  })
  flow.pushPartial('把鼠标移到右边')
  await waitFor(() => calls === 1)
  await flow.whenIdle()
  flow.pushPartial('把鼠标移到右边去')
  await sleep(20)
  assert.equal(calls, 1)
  assert.equal(flow.goal, '把鼠标移到右边去')
  await flow.pushFinal('把鼠标移到右边去吧')
  await sleep(20)
  assert.equal(calls, 1) // final adopted the finished early run
  assert.equal(said, 1)
  assert.equal(flow.goal, '把鼠标移到右边去吧')
  assert.equal(flow.state, 'idle')
})

test('frameProvider result is handed to the decider', async () => {
  let gotFrame = null
  const flow = new SkydiveFlow({
    actuator: fakeActuator(),
    frameProvider: async () => ({ jpeg: 'xx', width: 1280, height: 800, ts: 123 }),
    async *decide(ctx) { gotFrame = ctx.frame; yield 'done\n' },
  })
  await flow.submitText('看看屏幕')
  assert.deepEqual(gotFrame, { jpeg: 'xx', width: 1280, height: 800, ts: 123 })
  assert.deepEqual(flow.snapshot().frame, { width: 1280, height: 800, ts: 123 })
})

test('reflector runs once after a final run with actions, sees a fresh frame, and executes corrective DSL', async () => {
  const actuator = fakeActuator()
  let frames = 0
  const reflectCalls = []
  const events = []
  const flow = new SkydiveFlow({
    actuator,
    frameProvider: async () => ({ jpeg: 'f' + (++frames), width: 100, height: 50, ts: frames }),
    async *decide() { yield 'click 1 2\ndone\n' },
    reflect: async ({ frame, actions }) => { reflectCalls.push({ frame, actions }); return 'say 自审修正\nmove 3 4\ndone\n' },
  })
  flow.on((e) => events.push(e.kind))
  await flow.submitText('做点事')
  await flow.whenIdle()
  assert.equal(reflectCalls.length, 1)
  assert.equal(reflectCalls[0].frame.jpeg, 'f2')
  assert.equal(actuator.calls.length, 2)
  assert.deepEqual(actuator.calls[1], { kind: 'move', x: 3, y: 4 })
  assert.equal(flow.reply, '自审修正')
  assert.ok(events.includes('reflect_start') && events.includes('reflect') && events.includes('reflect_fix'))
})

test('reflector returning OK adds no actions, and early runs are not reflected', async () => {
  const actuator = fakeActuator()
  let calls = 0
  const flow = new SkydiveFlow({
    actuator,
    config: { partialStableMs: 0 },
    async *decide() { yield 'move 1 1\ndone\n' },
    reflect: async () => { calls++; return 'OK' },
  })
  await flow.submitText('做点事')
  await flow.whenIdle()
  assert.equal(calls, 1)
  assert.equal(actuator.calls.length, 1)
  calls = 0
  flow.pushPartial('移动到右边')
  await flow.whenIdle()
  assert.equal(calls, 0)
})

test('reflector timeout skips reflection and lets the run finish', async () => {
  const actuator = fakeActuator()
  let aborted = false
  const flow = new SkydiveFlow({
    actuator,
    config: { reflectTimeoutMs: 60 },
    async *decide() { yield 'move 1 1\ndone\n' },
    reflect: (_ctx, { signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => { aborted = true; resolve('') }, { once: true })
    }),
  })
  await flow.submitText('做点事')
  await flow.whenIdle()
  assert.equal(aborted, true)
  assert.equal(flow.state, 'idle')
  assert.equal(actuator.calls.length, 1)
})

test('multi-step visual loop: look captures a fresh frame and continues until done', async () => {
  const actuator = fakeActuator()
  let calls = 0
  let frameN = 0
  const seen = []
  const events = []
  const flow = new SkydiveFlow({
    actuator,
    config: { maxVisualSteps: 3 },
    frameProvider: async () => ({ jpeg: 'f' + (++frameN), width: 100, height: 50, ts: frameN }),
    async *decide(ctx) {
      calls++
      seen.push({ round: ctx.round, frame: ctx.frame && ctx.frame.jpeg, actions: ctx.actions.length, note: ctx.note })
      if (calls === 1) yield 'click 10 20\nlook 点中了没\n'
      else yield 'say 好了\ndone\n'
    },
  })
  flow.on((e) => events.push(e.kind))
  await flow.submitText('两步任务')
  await flow.whenIdle()
  assert.equal(calls, 2)
  assert.deepEqual(seen[1], { round: 2, frame: 'f2', actions: 1, note: '点中了没' })
  assert.equal(actuator.calls.length, 1)
  assert.equal(flow.reply, '好了')
  assert.ok(events.includes('observe'))
  assert.ok(!events.includes('observe_limit'))
  assert.equal(flow.state, 'idle')
})

test('maxVisualSteps caps look loops', async () => {
  const actuator = fakeActuator()
  let calls = 0
  const events = []
  const flow = new SkydiveFlow({
    actuator,
    config: { maxVisualSteps: 2 },
    frameProvider: async () => ({ jpeg: 'f', width: 10, height: 10, ts: 1 }),
    async *decide() { calls++; yield 'move 1 1\nlook 继续\n' },
  })
  flow.on((e) => events.push(e.kind))
  await flow.submitText('循环')
  await flow.whenIdle()
  assert.equal(calls, 2)
  assert.equal(actuator.calls.length, 2)
  assert.ok(events.includes('observe_limit'))
  assert.equal(flow.state, 'idle')
})

test('pause (takeover) aborts the run, keeps progress, and resume continues with actions noted', async () => {
  const actuator = fakeActuator()
  const seen = []
  const flow = new SkydiveFlow({
    actuator,
    async *decide(ctx) {
      seen.push(ctx.text)
      if (seen.length === 1) { yield 'move 10 20\nwait 60000\n'; return }
      yield 'say 已完成剩余步骤\ndone\n'
    },
  })
  const p = flow.submitText('打开页面并保存')
  await waitFor(() => flow.state === 'acting' && actuator.calls.length === 1)
  assert.equal(flow.pause('takeover'), true)
  await p
  assert.equal(flow.state, 'paused')
  assert.equal(flow.snapshot().paused, true)
  await flow.resume()
  await flow.whenIdle()
  assert.equal(seen.length, 2)
  assert.match(seen[1], /打开页面并保存/)
  assert.match(seen[1], /用户已手动接管过电脑/)
  assert.ok(seen[1].includes('"kind":"move"'))
  assert.equal(flow.reply, '已完成剩余步骤')
  assert.equal(flow.state, 'idle')
  assert.equal(flow.snapshot().paused, false)
})

test('unknown lines are ignored and decider errors surface cleanly', async () => {
  const actuator = fakeActuator()
  const flow = new SkydiveFlow({
    actuator,
    async *decide() {
      yield 'hello world\nnot a command\nclick 2 3\n'
    },
  })
  await flow.submitText('x')
  assert.equal(actuator.calls.length, 1)
  assert.equal(flow.state, 'idle')

  const flow2 = new SkydiveFlow({
    actuator,
    async *decide() { throw new Error('model down') },
  })
  const events = []
  flow2.on((e) => events.push(e))
  await flow2.submitText('x')
  await flow2.whenIdle()
  assert.equal(flow2.error, 'model down')
  assert.ok(events.some((e) => e.kind === 'error'))
  assert.equal(flow2.state, 'idle')
})

test('assessRisk: matches high-risk CJK/English labels and ignores harmless or empty ones', () => {
  assert.equal(assessRisk('删除'), '删除')
  assert.equal(assessRisk('确认删除'), '确认删除') // the most specific (longest) match wins
  assert.equal(assessRisk('永久删除此文件'), '永久删除')
  assert.equal(assessRisk('立即支付 ¥99'), '立即支付')
  assert.equal(assessRisk('发送'), '发送')
  assert.equal(assessRisk('Send'), 'send')
  assert.equal(assessRisk('  DELETE  '), 'delete')
  assert.equal(assessRisk('Factory Reset'), 'factory reset')
  assert.equal(assessRisk('最小化'), null)
  assert.equal(assessRisk('确定'), null)
  assert.equal(assessRisk('保存'), null)
  assert.equal(assessRisk('Sender name'), null) // whole-word match only
  assert.equal(assessRisk(''), null)
  assert.equal(assessRisk(null), null)
  assert.equal(assessRisk(undefined), null)
  assert.ok(RISK_WORDS.includes('删除'))
  assert.equal(looksLikeMessageInput('输入消息…'), true)
  assert.equal(looksLikeMessageInput('Type a message'), true)
  assert.equal(looksLikeMessageInput('搜索'), false)
})

test('safety guard turns a risky click into a confirm gate; approval lets it run marked as approved', async () => {
  const actuator = fakeActuator()
  const guarded = []
  const events = []
  const flow = new SkydiveFlow({
    actuator,
    guard: async (action) => {
      guarded.push(action)
      if (action.kind === 'click' && action.x === 10) return { risky: true, label: '删除', text: '安全确认：即将点击「删除」。允许执行吗？' }
      return null
    },
    async *decide() { yield 'click 10 20\nclick 30 40\ndone\n' },
  })
  flow.on((e) => events.push(e))
  const p = flow.submitText('清理')
  await waitFor(() => flow.state === 'confirming' && flow.snapshot().pendingConfirm)
  assert.equal(flow.snapshot().pendingConfirm, '安全确认：即将点击「删除」。允许执行吗？')
  assert.equal(actuator.calls.length, 0, 'risky click must not run before approval')
  flow.approve(true)
  await p
  await flow.whenIdle()
  assert.equal(actuator.calls.length, 2)
  assert.equal(actuator.calls[0].safetyApproved, true, 'approved action carries the one-shot marker')
  assert.equal(actuator.calls[1].safetyApproved, undefined, 'non-risky action is untouched')
  assert.equal(guarded.length, 2, 'guard consulted for every click')
  assert.ok(events.some((e) => e.kind === 'safety_approved' && e.label === '删除'))
  assert.equal(flow.state, 'idle')
})

test('safety guard denial cancels the risky action and the rest of the run', async () => {
  const actuator = fakeActuator()
  const events = []
  const flow = new SkydiveFlow({
    actuator,
    guard: async () => ({ risky: true, label: '支付', text: '安全确认：即将点击「立即支付」。' }),
    async *decide() { yield 'click 50 60\ndone\n' },
  })
  flow.on((e) => events.push(e))
  const p = flow.submitText('付款')
  await waitFor(() => flow.state === 'confirming')
  flow.approve(false)
  await p
  await flow.whenIdle()
  assert.equal(actuator.calls.length, 0)
  assert.equal(flow.reply, '已取消')
  assert.equal(flow.state, 'idle')
  assert.ok(events.some((e) => e.kind === 'done' && e.cancelled === true))
  assert.ok(!events.some((e) => e.kind === 'safety_approved'))
})

test('safety guard: non-risky actions run immediately, errors in the guard fail open, and stop aborts a pending gate', async () => {
  const actuator = fakeActuator()
  let mode = 'none'
  const flow = new SkydiveFlow({
    actuator,
    guard: async (action) => {
      if (mode === 'throw') throw new Error('uia unavailable')
      if (mode === 'risky') return { risky: true, label: '删除' }
      return null
    },
    async *decide() { yield 'move 5 5\nclick 6 6\ndone\n' },
  })
  const events = []
  flow.on((e) => events.push(e))
  await flow.submitText('普通操作')
  await flow.whenIdle()
  assert.equal(actuator.calls.length, 2, 'no confirm when guard returns null')

  mode = 'throw'
  await flow.submitText('普通操作2')
  await flow.whenIdle()
  assert.equal(actuator.calls.length, 4, 'guard failure fails open')
  assert.ok(events.some((e) => e.kind === 'log' && /安全检测失败/.test(e.message)))

  mode = 'risky'
  const p = flow.submitText('危险操作')
  await waitFor(() => flow.state === 'confirming')
  assert.equal(actuator.calls.length, 4)
  flow.stop('test')
  await p
  await flow.whenIdle()
  assert.equal(actuator.calls.length, 4, 'stopped while waiting for confirmation -> no action')
  assert.equal(flow.state, 'idle')
})

test('parseActionLine: window action and instant planner (zero-model fast path)', () => {
  assert.deepEqual(parseActionLine('window minimize'), { kind: 'window', op: 'minimize' })
  assert.deepEqual(parseActionLine('window maximize'), { kind: 'window', op: 'maximize' })
  assert.deepEqual(parseActionLine('window restore'), { kind: 'window', op: 'restore' })
  assert.deepEqual(parseActionLine('window restore_last'), { kind: 'window', op: 'restore_last' })
  assert.equal(parseActionLine('window explode'), null)

  // 窗口控制：用户之前“最小化没点中”的那类指令现在完全不经过模型
  assert.match(buildInstantPlan('把当前页面最小化。'), /^window minimize\nsay 已最小化当前窗口。\ndone$/)
  assert.match(buildInstantPlan('最小化当前窗口'), /^window minimize\n/)
  assert.match(buildInstantPlan('最小化的创。'), /^window restore_last\n/) // ASR fragment of “(把刚刚)最小化的窗(口)…” → reopen it
  assert.match(buildInstantPlan('最小化这窗'), /^window minimize\n/)
  assert.match(buildInstantPlan('最小化'), /^window minimize\n/)
  assert.match(buildInstantPlan('最小化这个窗口'), /^window minimize\n/)
  assert.match(buildInstantPlan('把当前窗口最大化吧'), /^window maximize\n/)
  assert.match(buildInstantPlan('还原窗口大小'), /^window restore\n/)
  assert.match(buildInstantPlan('取消最大化'), /^window restore\n/)
  assert.match(buildInstantPlan('显示桌面'), /^key win\+d\nsay 已显示桌面。\ndone$/)
  assert.match(buildInstantPlan('最小化所有窗口'), /^key win\+d\n/)

  // 鼠标到屏幕指定位置
  assert.match(buildInstantPlan('把鼠标移到屏幕正中央'), /^move 500 500\n/)
  assert.match(buildInstantPlan('移动鼠标到屏幕中心'), /^move 500 500\n/)
  assert.match(buildInstantPlan('请把鼠标放到屏幕右上角'), /^move 980 20\n/)
  assert.match(buildInstantPlan('移到屏幕左下'), /^move 20 980\n/)
  assert.match(buildInstantPlan('鼠标移到屏幕中间'), /^move 500 500\n/)

  // 纯寒暄直接回复，不调用模型
  assert.match(buildInstantPlan('你好'), /^say 我在。想让我做什么？\ndone$/)
  assert.match(buildInstantPlan('谢谢！'), /^say 不客气。\ndone$/)
  assert.match(buildInstantPlan('你是谁'), /^say 我是 Skydive Flow/)

  // 不确定 / 否定 / 复合指令 → 交回模型
  assert.equal(buildInstantPlan('打开记事本'), null)
  assert.equal(buildInstantPlan('不要最小化'), null)
  assert.equal(buildInstantPlan('把窗口最小化然后关闭'), null)
  assert.equal(buildInstantPlan('把鼠标移到屏幕中央并点击'), null)
  assert.equal(buildInstantPlan('把鼠标移到屏幕中央，然后说到了'), null)
  assert.equal(buildInstantPlan('把当前窗口最小化后把鼠标移到右上角'), null)
  assert.equal(buildInstantPlan('帮我看看这个窗口最小化了没'), null)
  assert.equal(buildInstantPlan(''), null)
  assert.equal(buildInstantPlan(null), null)
})

test('window action flows through the engine to the actuator (instant plan path)', async () => {
  const actuator = fakeActuator()
  const flow = new SkydiveFlow({
    actuator,
    async *decide() {
      const plan = buildInstantPlan('把当前页面最小化。')
      assert.ok(plan)
      yield plan
    },
  })
  await flow.submitText('把当前页面最小化。')
  await flow.whenIdle()
  assert.equal(actuator.calls.length, 1)
  assert.deepEqual(actuator.calls[0], { kind: 'window', op: 'minimize' })
  assert.equal(flow.reply, '已最小化当前窗口。')
  assert.equal(flow.state, 'idle')
})

test('instant app launch: query extraction, local shortcut matching, and launch DSL parsing', () => {
  assert.equal(extractAppLaunchQuery('打开微信'), '微信')
  assert.equal(extractAppLaunchQuery('帮我打开记事本吧'), '记事本')
  assert.equal(extractAppLaunchQuery('开一下计算器'), '计算器')
  assert.equal(extractAppLaunchQuery('启动记事本'), '记事本')
  assert.equal(extractAppLaunchQuery('打开微信并输入你好'), null) // compound -> model
  assert.equal(extractAppLaunchQuery('不要打开微信'), null)
  assert.equal(extractAppLaunchQuery('你好'), null)
  assert.equal(extractAppLaunchQuery('打开'), null)

  const items = [
    { name: '微信', path: 'C:\\Start\\微信.lnk' },
    { name: '记事本', path: 'C:\\Start\\记事本.lnk' },
    { name: 'Microsoft Edge', path: 'C:\\Start\\Edge.lnk' },
    { name: '计算器', path: 'C:\\Start\\计算器.lnk' },
  ]
  assert.equal(pickAppShortcut(items, '微信').path, 'C:\\Start\\微信.lnk')
  assert.equal(pickAppShortcut(items, '记事本').path, 'C:\\Start\\记事本.lnk')
  assert.equal(pickAppShortcut(items, '浏览器').path, 'C:\\Start\\Edge.lnk')
  assert.equal(pickAppShortcut(items, 'edge').path, 'C:\\Start\\Edge.lnk')
  assert.equal(pickAppShortcut(items, '画图'), null) // not in local index -> falls back to the model
  assert.equal(pickAppShortcut([], '微信'), null)
  // 中文泛化词不做“包含”匹配，避免误选无关应用
  assert.equal(pickAppShortcut([{ name: '东方财富终端', path: 'x.lnk' }], '终端'), null)
  assert.equal(pickAppShortcut([{ name: 'Reset Spyder Settings', path: 'x.lnk' }], '设置'), null)
  // 内置系统工具（商店应用没有 .lnk 时的兜底）
  const builtin = [
    { name: '记事本', path: 'C:\\Windows\\System32\\notepad.exe' },
    { name: 'Microsoft Edge', path: 'C:\\Start\\Edge.lnk' },
    { name: 'Visual Studio Code', path: 'C:\\Start\\Code.lnk' },
  ]
  assert.equal(pickAppShortcut(builtin, '记事本').path, 'C:\\Windows\\System32\\notepad.exe')
  assert.equal(pickAppShortcut(builtin, '浏览器').path, 'C:\\Start\\Edge.lnk')
  assert.equal(pickAppShortcut(builtin, 'code').path, 'C:\\Start\\Code.lnk') // ASCII loose match only
  const b64 = Buffer.from('C:\\Start\\微信.lnk', 'utf8').toString('base64url')
  assert.deepEqual(parseActionLine('launch ' + b64), { kind: 'launch', path: 'C:\\Start\\微信.lnk' })
  assert.equal(parseActionLine('launch'), null)
})

test('instantHint skips the pre-decision frame capture for local instant commands', async () => {
  const actuator = fakeActuator()
  let frames = 0
  const flow = new SkydiveFlow({
    actuator,
    instantHint: (t) => t === '把鼠标移到屏幕正中央',
    frameProvider: async () => { frames++; return { jpeg: 'f', width: 10, height: 10, ts: 1 } },
    async *decide() { yield buildInstantPlan('把鼠标移到屏幕正中央') },
  })
  await flow.submitText('把鼠标移到屏幕正中央')
  await flow.whenIdle()
  assert.equal(frames, 0, 'no screenshot for instant commands')
  assert.equal(actuator.calls.length, 1)
  assert.deepEqual(actuator.calls[0], { kind: 'move', x: 500, y: 500 })
  assert.equal(flow.reply, '已移动到屏幕中央。')

  let frames2 = 0
  const flow2 = new SkydiveFlow({
    actuator: fakeActuator(),
    instantHint: () => false,
    frameProvider: async () => { frames2++; return { jpeg: 'f', width: 10, height: 10, ts: 1 } },
    async *decide() { yield 'done\n' },
  })
  await flow2.submitText('普通任务')
  await flow2.whenIdle()
  assert.equal(frames2, 1, 'model path still captures a frame')
})

test('classifyConfirmReply: allow/deny words vs a new instruction (which must supersede, not be ignored)', () => {
  assert.equal(classifyConfirmReply('允许'), 'allow')
  assert.equal(classifyConfirmReply('允许。'), 'allow')
  assert.equal(classifyConfirmReply('确认授权'), 'allow')
  assert.equal(classifyConfirmReply('好的'), 'allow')
  assert.equal(classifyConfirmReply('继续'), 'allow')
  assert.equal(classifyConfirmReply('可以。'), 'allow')
  assert.equal(classifyConfirmReply('拒绝'), 'deny')
  assert.equal(classifyConfirmReply('算了'), 'deny')
  assert.equal(classifyConfirmReply('取消'), 'deny')
  assert.equal(classifyConfirmReply('不用了'), 'deny')
  assert.equal(classifyConfirmReply('不要了'), 'deny')
  assert.equal(classifyConfirmReply('打开记事本'), 'other')
  assert.equal(classifyConfirmReply('把鼠标移到屏幕中央'), 'other')
  assert.equal(classifyConfirmReply('不要删除，打开记事本'), 'other')
  assert.equal(classifyConfirmReply(''), 'other')
  assert.equal(classifyConfirmReply(null), 'other')
})

test('isStopCommand: tolerates repeated/short stop phrases, but not normal commands that merely contain 停止', () => {
  assert.equal(isStopCommand('停止'), true)
  assert.equal(isStopCommand('停止，停。'), true)      // 实测日志里的原话
  assert.equal(isStopCommand('停止，停'), true)
  assert.equal(isStopCommand('停'), true)
  assert.equal(isStopCommand('停停停'), true)
  assert.equal(isStopCommand('停下'), true)
  assert.equal(isStopCommand('停下来'), true)
  assert.equal(isStopCommand('停一下'), true)
  assert.equal(isStopCommand('停下来吧！'), true)
  assert.equal(isStopCommand('先停'), true)
  assert.equal(isStopCommand('马上停止'), true)
  assert.equal(isStopCommand('取消任务'), true)
  assert.equal(isStopCommand('取消'), true)
  assert.equal(isStopCommand('算了'), true)
  assert.equal(isStopCommand('别动了'), true)
  assert.equal(isStopCommand('暂停'), true)
  assert.equal(isStopCommand('不要继续了'), true)
  assert.equal(isStopCommand('stop'), true)
  assert.equal(isStopCommand('停止播放音乐'), false)
  assert.equal(isStopCommand('停车'), false)
  assert.equal(isStopCommand('帮我打开记事本'), false)
  assert.equal(isStopCommand('停靠一下'), false)
  assert.equal(isStopCommand(''), false)
  assert.equal(isStopCommand(null), false)
})

test('a new instruction supersedes a pending confirmation (host stops the old run, then starts fresh, not merged)', async () => {
  const actuator = fakeActuator()
  const seen = []
  const flow = new SkydiveFlow({
    actuator,
    async *decide(ctx) {
      seen.push(ctx.text)
      if (seen.length === 1) { yield 'confirm 要删除这个文件吗？\n'; return }
      yield 'say 好的，打开记事本\ndone\n'
    },
  })
  const first = flow.submitText('删除文件')
  await waitFor(() => flow.state === 'confirming' && flow.snapshot().pendingConfirm)
  // 模拟 Host：final 语音不是“允许/拒绝”而是一条新指令 → stop('superseded') + pushFinal(新文本)
  assert.equal(classifyConfirmReply('打开记事本'), 'other')
  flow.stop('superseded')
  await first
  assert.equal(flow.state, 'idle')
  await flow.pushFinal('打开记事本')
  await flow.whenIdle()
  assert.equal(seen.length, 2)
  assert.equal(seen[1], '打开记事本', 'new instruction runs as a fresh goal, not "old goal + supplement"')
  assert.equal(flow.reply, '好的，打开记事本')
  assert.equal(actuator.calls.length, 0)
  assert.equal(flow.state, 'idle')
})

test('overlay guidance DSL: point/circle/arrow/label/clear parse and reject out-of-range', () => {
  assert.deepEqual(parseActionLine('point 300 250'), { kind: 'overlay', op: 'point', x: 300, y: 250 })
  assert.deepEqual(parseActionLine('point 300 250 点这里'), { kind: 'overlay', op: 'point', x: 300, y: 250, text: '点这里' })
  assert.deepEqual(parseActionLine('label 500 120 第一步：打开设置'), { kind: 'overlay', op: 'label', x: 500, y: 120, text: '第一步：打开设置' })
  assert.equal(parseActionLine('label 500 120'), null)
  assert.deepEqual(parseActionLine('circle 500 500 开关在这里'), { kind: 'overlay', op: 'circle', x: 500, y: 500, text: '开关在这里' })
  assert.deepEqual(parseActionLine('circle 100 100 300 200'), { kind: 'overlay', op: 'circle', x: 100, y: 100, x2: 300, y2: 200 })
  assert.deepEqual(parseActionLine('arrow 800 200 600 400 拖到这里'), { kind: 'overlay', op: 'arrow', x: 800, y: 200, x2: 600, y2: 400, text: '拖到这里' })
  assert.deepEqual(parseActionLine('clear'), { kind: 'overlay', op: 'clear' })
  assert.equal(parseActionLine('point 1200 10'), null)
  assert.equal(parseActionLine('arrow 10 20 30'), null)
  assert.equal(parseActionLine('circle abc def'), null)
})

test('overlay actions flow through to the actuator without triggering safety confirms', async () => {
  const actuator = fakeActuator()
  const events = []
  const flow = new SkydiveFlow({
    actuator,
    guard: async () => ({ risky: true, label: '误触发' }),
    async *decide() { yield 'point 300 250 点这里\narrow 800 200 600 400\nsay 标出来了\ndone\n' },
  })
  flow.on((e) => events.push(e.kind))
  await flow.submitText('教我怎么切换深色模式')
  await flow.whenIdle()
  assert.equal(actuator.calls.length, 2)
  assert.deepEqual(actuator.calls[0], { kind: 'overlay', op: 'point', x: 300, y: 250, text: '点这里' })
  assert.deepEqual(actuator.calls[1], { kind: 'overlay', op: 'arrow', x: 800, y: 200, x2: 600, y2: 400 })
  assert.equal(flow.reply, '标出来了')
  assert.ok(!events.includes('confirming'))
})

test('stripWakeWord: optional wake-word gate for ambient speech (off when empty)', () => {
  assert.equal(stripWakeWord('打开记事本', ''), '打开记事本')
  assert.equal(stripWakeWord('打开记事本', undefined), '打开记事本')
  assert.equal(stripWakeWord('小天，打开记事本', '小天'), '打开记事本')
  assert.equal(stripWakeWord('小天 打开记事本', '小天'), '打开记事本')
  assert.equal(stripWakeWord('小天。把鼠标移到屏幕中央', '小天'), '把鼠标移到屏幕中央')
  assert.equal(stripWakeWord(' Hey, open notepad', 'hey'), 'open notepad')
  assert.equal(stripWakeWord('打开记事本', '小天'), null) // no wake word -> ignored when gate is on
  assert.equal(stripWakeWord('今天天气不错', '小天'), null)
  assert.equal(stripWakeWord('小天', '小天'), '') // wake word only -> nothing to run
})

test('minimize-desktop phrases hit the foreground window (not Win+D); show-desktop / minimize-all still use Win+D', () => {
  assert.match(buildInstantPlan('最小化桌面'), /^window minimize\n/)
  assert.match(buildInstantPlan('把桌面最小化'), /^window minimize\n/)
  assert.match(buildInstantPlan('把桌面上的窗口最小化'), /^window minimize\n/)
  assert.match(buildInstantPlan('最小化最上层窗口'), /^window minimize\n/)
  assert.match(buildInstantPlan('把最上面的窗口最小化'), /^window minimize\n/)
  assert.match(buildInstantPlan('最小化当前窗口'), /^window minimize\n/)
  assert.match(buildInstantPlan('最小化所有窗口'), /^key win\+d\n/)
  assert.match(buildInstantPlan('显示桌面'), /^key win\+d\n/)
  assert.match(buildInstantPlan('收起全部窗口'), /^key win\+d\n/)
  assert.match(buildInstantPlan('把最上面的窗口最大化'), /^window maximize\n/)
  assert.match(buildInstantPlan('还原最上面的窗口'), /^window restore\n/)
})

test('restore-last: reopen the window that was just minimized (not win+shift+m / not the current foreground window)', () => {
  for (const t of [
    '把刚刚最小化的界面打开',
    '把刚才最小化的窗口打开',
    '把刚刚最小化的那个窗口重新打开',
    '把刚才最小化掉的窗口恢复',
    '把刚刚最小化的界面再打开',
    '把刚才最小化的窗口恢复到前台',
    '把刚刚最小化窗口打开',
    '打开刚刚最小化的窗口',
    '恢复刚才最小化的界面',
    '重新打开刚刚最小化的那个窗口',
    '刚刚最小化的窗口打开',
    '再把刚刚最小化的界面打开',
    '把刚才的窗口打开',
    '恢复刚才的窗口',
    '把刚刚最小化的创打开', // ASR homophone
    '把刚刚最小化的创', // ASR dropped “打开”
    '最小化的窗',
    '最小化的创。',
    '最小化的窗口',
    '刚刚最小化的界面',
    '把刚才最小化的窗口',
  ]) {
    assert.match(buildInstantPlan(t), /^window restore_last\nsay 已恢复刚刚最小化的窗口。\ndone$/, t)
  }
  // 明确要求“全部恢复”才用 win+shift+m
  assert.match(buildInstantPlan('恢复所有最小化窗口'), /^key win\+shift\+m\n/)
  assert.match(buildInstantPlan('把所有最小化的窗口都打开'), /^key win\+shift\+m\n/)
  assert.match(buildInstantPlan('打开全部最小化的窗口'), /^key win\+shift\+m\n/)
  // 否定 / 其它动作 / 普通启动不能被误判成恢复窗口
  assert.equal(buildInstantPlan('不要打开刚刚最小化的窗口'), null)
  assert.equal(buildInstantPlan('把刚刚最小化的窗口关闭'), null)
  assert.equal(buildInstantPlan('打开记事本'), null)
  assert.equal(buildInstantPlan('把窗口最小化然后关闭'), null)
  assert.match(buildInstantPlan('最小化这个窗口'), /^window minimize\n/)
})

test('honesty guard classifiers: action requests vs explanation, and false completion claims', () => {
  assert.equal(looksLikeActionRequest('最小化桌面'), true)
  assert.equal(looksLikeActionRequest('把最上面的窗口最小化'), true)
  assert.equal(looksLikeActionRequest('打开记事本'), true)
  assert.equal(looksLikeActionRequest('解释一下怎么最小化窗口'), false)
  assert.equal(looksLikeActionRequest('有的时候他不听我的指令，他在骗我'), false)
  // 2026-12-29 01:51 的真实“只说不做”回复：
  assert.equal(looksLikeCompletionClaim('现在桌面只有 DeepSeek Harness 这一层窗口，已最小化。'), true)
  assert.equal(looksLikeCompletionClaim('已打开记事本。'), true)
  assert.equal(looksLikeCompletionClaim('搞定了'), true)
  assert.equal(looksLikeCompletionClaim('我没有执行任何桌面操作，所以还没有最小化。'), false)
  assert.equal(looksLikeCompletionClaim('哪里不像？说说具体哪块不对。'), false)
  assert.equal(looksLikeCompletionClaim('我在。想让我做什么？'), false)
})
