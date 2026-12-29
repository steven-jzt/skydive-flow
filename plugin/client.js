/**
 * Skydive Flow — DSH Web Client 插件。
 * 在 shell.overlay 浮层里挂一个状态胶囊；展开后可看转录/回复/动作日志、发文本指令、确认/拒绝、开始聆听、急停。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-skydive-flow',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef } = React
    const STATE_LABEL = { idle: '待命', deciding: '思考中', acting: '操作中', confirming: '等待确认', reflecting: '自审中', paused: '已暂停·接管' }
    const fmtAction = (a) => {
      if (!a || !a.kind) return ''
      if (a.kind === 'click') return `click ${a.button === 'right' ? 'right ' : ''}${a.count === 2 ? 'double ' : ''}${Math.round(a.x)},${Math.round(a.y)}`
      if (a.kind === 'move') return `move ${Math.round(a.x)},${Math.round(a.y)}`
      if (a.kind === 'type') return `type ${a.text}`
      if (a.kind === 'key') return `key ${Array.isArray(a.combo) ? a.combo.join('+') : a.combo}`
      if (a.kind === 'scroll') return `scroll ${a.dx} ${a.dy}`
      if (a.kind === 'say') return `say ${a.text}`
      if (a.kind === 'overlay') return `overlay ${a.op}${a.x != null ? ` ${Math.round(a.x)},${Math.round(a.y)}` : ''}${a.text ? ` ${String(a.text).slice(0, 16)}` : ''}`
      return a.kind
    }

    function apply(ctx) {
      const call = async (method, payload, signal) => {
        const r = await ctx.connection.rpc.call('/skydive-flow', method, payload || {}, signal)
        if (!r || r.ok === false) {
          const msg = (r && r.error && (r.error.message || r.error)) || '调用失败'
          throw new Error(String(msg))
        }
        return r.value
      }

      function FlowPill() {
        const [snap, setSnap] = useState(null)
        const [open, setOpen] = useState(false)
        const [text, setText] = useState('')
        const [busy, setBusy] = useState(false)
        const [err, setErr] = useState('')

        useEffect(() => {
          const ac = new AbortController()
          let stopped = false
          const tick = async () => {
            try {
              const s = await call('status', {}, ac.signal)
              if (!stopped) { setSnap(s); setErr('') }
            } catch (e) {
              if (!stopped && !ac.signal.aborted) setErr(String(e && e.message || e))
            }
          }
          tick()
          const timer = setInterval(tick, open ? 800 : 1500)
          return () => { stopped = true; clearInterval(timer); ac.abort() }
        }, [open])

        const state = snap && snap.state || 'idle'
        const label = STATE_LABEL[state] || state
        const model = snap && snap.model && !snap.model.error ? `${snap.model.provider} / ${snap.model.model}` : ''
        const sidecar = snap && snap.sidecar || {}
        const doCall = async (method, payload) => {
          setBusy(true)
          try {
            const s = await call(method, payload)
            setSnap(s)
            if (s && s.error) setErr(String(s.error))
            else if (s && s.ok === false) setErr(String(s.note || '操作失败'))
            return s
          } catch (e) {
            setErr(String(e && e.message || e))
          } finally { setBusy(false) }
        }
        const send = async () => {
          const t = text.trim()
          if (!t) return
          await doCall('submit', { text: t })
          setText('')
        }

        const dotColor = state === 'idle' ? '#8a8f98' : state === 'confirming' ? '#e69723' : state === 'acting' ? '#24a374' : '#4c8dff'

        const pill = h('button', {
          type: 'button',
          onClick: () => setOpen((v) => !v),
          title: 'Skydive Flow · ' + label,
          style: {
            display: 'flex', alignItems: 'center', gap: 8, height: 34, padding: '0 12px',
            borderRadius: 17, border: '1px solid ' + (state === 'confirming' ? 'var(--dsw-alias-border-focus, #e69723)' : 'var(--dsw-alias-border-secondary, rgba(128,128,128,.28))'),
            background: 'var(--dsw-alias-bg-layer-2, rgba(255,255,255,.9))',
            color: 'var(--dsw-alias-label-primary, #1f2328)',
            boxShadow: '0 6px 22px rgba(0,0,0,.16)', cursor: 'pointer', font: 'inherit', fontSize: 13,
            backdropFilter: 'blur(18px)', WebkitBackdropFilter: 'blur(18px)',
          },
        },
          h('span', { 'aria-hidden': true, style: { width: 8, height: 8, borderRadius: '50%', background: dotColor, boxShadow: state === 'acting' ? `0 0 0 4px ${dotColor}33` : 'none' } }),
          h('span', { style: { fontWeight: 600, letterSpacing: '.02em' } }, 'Skydive Flow'),
          h('span', { style: { opacity: .68 } }, label),
          snap && snap.pendingConfirm ? h('span', { style: { color: '#e69723', fontWeight: 600 } }, '· 需要确认') : null,
        )

        if (!open) return h('div', { style: { position: 'fixed', right: 24, top: 64, zIndex: 70, pointerEvents: 'auto' } }, pill)

        const actions = (snap && snap.actions || []).slice(-6)
        const events = (snap && snap.events || []).filter((e) => e.kind === 'error' || e.kind === 'transcript' || e.kind === 'sidecar_ready' || e.kind === 'sidecar_exit').slice(-3)

        const btn = (labelText, onClick, opts = {}) => h('button', {
          type: 'button', disabled: busy || opts.disabled,
          onClick,
          style: {
            height: 30, padding: '0 12px', borderRadius: 8, cursor: 'pointer', font: 'inherit', fontSize: 12,
            border: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.28))',
            background: opts.primary ? 'var(--dsw-alias-accent-fill, #2f6feb)' : 'transparent',
            color: opts.primary ? '#fff' : 'var(--dsw-alias-label-primary, #1f2328)',
            opacity: (busy || opts.disabled) ? .55 : 1,
          },
        }, labelText)

        // ---- 设置面板：读写 Host 的 /skydive-flow set-settings（落盘到 ~/.dsh-skydive-flow/config.json） ----
        const settings = (snap && snap.settings) || {}
        const setSetting = (key, value) => doCall('set-settings', { set: { [key]: value } })
        const checkRow = (key, labelText) => h('label', { key, style: { display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', cursor: 'pointer' } },
          h('input', {
            type: 'checkbox', checked: Boolean(settings[key]), disabled: busy,
            onChange: (e) => setSetting(key, e.target.checked),
            style: { margin: 0, accentColor: 'var(--dsw-alias-accent-fill, #2f6feb)' },
          }),
          h('span', null, labelText),
        )
        const stepper = (key, labelText, min, max) => {
          const cur = Number(settings[key])
          const val = Number.isFinite(cur) ? cur : min
          const mini = (sign, next, disabled) => h('button', {
            type: 'button', disabled: busy || disabled, onClick: () => setSetting(key, next),
            style: {
              width: 24, height: 22, padding: 0, borderRadius: 6, cursor: 'pointer', font: 'inherit', fontSize: 13, lineHeight: '20px',
              border: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.28))', background: 'transparent',
              color: 'var(--dsw-alias-label-primary, #1f2328)', opacity: (busy || disabled) ? .4 : 1,
            },
          }, sign)
          return h('div', { key, style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '3px 0' } },
            h('span', null, labelText),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 4 } },
              mini('−', Math.max(min, val - 1), val <= min),
              h('span', { style: { minWidth: 22, textAlign: 'center', fontVariantNumeric: 'tabular-nums' } }, String(settings[key] ?? '—')),
              mini('+', Math.min(max, val + 1), val >= max),
            ),
          )
        }
        const settingsPanel = h('details', {
          style: { marginTop: 8, borderTop: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.22))', paddingTop: 6 },
        },
          h('summary', { style: { cursor: 'pointer', fontSize: 12, fontWeight: 600, outline: 'none', userSelect: 'none' } }, '设置'),
          h('div', { style: { marginTop: 4, fontSize: 12 } },
            checkRow('tts', '语音播报'),
            checkRow('partialAsr', '流式识别（边说边做）'),
            checkRow('safetyGate', '高危操作需确认（删除/支付/发送等）'),
            checkRow('reflect', '完成后自审（较慢）'),
            checkRow('bargeIn', '播报时可直接说话打断'),
            checkRow('floatingBar', '显示左上角黑色悬浮条（切到其他应用时）'),
            stepper('maxVisualSteps', '视觉轮数上限', 1, 8),
            stepper('earlyMinChars', '提前执行最少字数', 4, 30),
            h('div', { style: { fontSize: 10, opacity: .55, marginTop: 4 } }, '自动保存到 ~/.dsh-skydive-flow/config.json'),
          ),
        )

        const card = h('div', {
          style: {
            width: 340, maxWidth: '92vw', marginTop: 8, borderRadius: 16, padding: 14, boxSizing: 'border-box',
            background: 'var(--dsw-alias-bg-layer-2, rgba(255,255,255,.94))',
            border: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.28))',
            boxShadow: '0 16px 48px rgba(0,0,0,.22)', color: 'var(--dsw-alias-label-primary, #1f2328)',
            fontSize: 13, lineHeight: 1.5, backdropFilter: 'blur(20px)', WebkitBackdropFilter: 'blur(20px)',
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 } },
            h('strong', { style: { fontSize: 14 } }, 'Skydive Flow'),
            h('span', { style: { fontSize: 11, opacity: .65 } }, `v${snap && snap.version || '0.1.0'} · sidecar ${sidecar.running ? '运行中' : sidecar.available ? '未启动' : '缺失'}`),
          ),
          model ? h('div', { style: { fontSize: 11, opacity: .6, marginBottom: 6 } }, '模型: ' + model) : null,
          snap && snap.goal ? h('div', { style: { fontSize: 12, marginBottom: 4 } },
            h('span', { style: { opacity: .6 } }, '指令  '), snap.goal.split('\n').join('  '),
          ) : null,
          snap && snap.reply ? h('div', { style: { fontSize: 12, marginBottom: 4 } },
            h('span', { style: { opacity: .6 } }, '回复  '), snap.reply,
          ) : null,
          snap && snap.pendingConfirm ? h('div', { style: { margin: '8px 0', padding: 8, borderRadius: 10, background: 'rgba(230,151,35,.12)' } },
            h('div', { style: { marginBottom: 6 } }, '⚠ ' + snap.pendingConfirm),
            h('div', { style: { display: 'flex', gap: 8 } },
              btn('允许', () => doCall('confirm', { approve: true }), { primary: true }),
              btn('拒绝', () => doCall('confirm', { approve: false })),
            ),
          ) : null,
          actions.length ? h('div', { style: { margin: '8px 0 6px' } },
            h('div', { style: { fontSize: 11, opacity: .6, marginBottom: 3 } }, '动作'),
            ...actions.map((a, i) => h('div', { key: i, style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 11, whiteSpace: 'pre-wrap', opacity: .85 } }, '› ' + fmtAction(a))),
          ) : null,
          err || (snap && snap.error) || events.length ? h('div', { style: { margin: '6px 0', fontSize: 11, color: 'var(--dsw-alias-label-danger, #c4452f)' } },
            err || (snap && snap.error) ? String(err || snap.error) : null,
            ...events.filter((e) => e.kind === 'error' || e.kind === 'sidecar_exit').map((e, i) => h('div', { key: i }, String(e.message || e.kind))),
          ) : null,
          h('div', { style: { display: 'flex', gap: 6, marginTop: 8 } },
            h('input', {
              value: text, onChange: (e) => setText(e.target.value),
              onKeyDown: (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send() } },
              placeholder: '输入桌面指令，例如：把鼠标移到屏幕中心双击',
              style: {
                flex: 1, minWidth: 0, height: 30, padding: '0 10px', borderRadius: 8, fontSize: 12, font: 'inherit',
                border: '1px solid var(--dsw-alias-border-secondary, rgba(128,128,128,.28))',
                background: 'var(--dsw-alias-bg-layer-1, transparent)', color: 'inherit', outline: 'none',
              },
            }),
            btn('发送', send, { primary: true, disabled: busy || !text.trim() }),
          ),
          h('div', { style: { display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' } },
            btn(snap && snap.listening ? '停止聆听' : '开始聆听', () => doCall('listen', { on: !(snap && snap.listening) })),
            btn('急停', () => doCall('stop', {})),
          ),
          settingsPanel,
        )
        return h('div', { style: { position: 'fixed', right: 24, top: 64, zIndex: 70, pointerEvents: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'flex-end' } }, pill, card)
      }

      ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'skydive-flow', order: 1600 }, FlowPill))
    }

    return { inject: ['slots', 'connection'], apply }
  },
  meta: () => ({ stylesheets: {} }),
})
