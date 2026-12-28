/**
 * Skydive Flow — 原生悬浮窗 sidecar 的 NDJSON 桥。
 * Host（Node/Cordis）与 SkydiveOverlay.exe（Windows 原生）之间一行一个 JSON。
 */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { EventEmitter } from 'node:events'

export class SidecarBridge extends EventEmitter {
  constructor({ exePath, args = [], log = () => {} }) {
    super()
    this.exePath = exePath
    this.args = args
    this.log = log
    this.proc = null
    this._seq = 0
    this._pending = new Map()
  }

  get running() { return Boolean(this.proc) }

  start() {
    if (this.proc) return true
    let child
    try {
      child = spawn(this.exePath, this.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    } catch (err) {
      this.log(`sidecar spawn failed: ${String(err?.message ?? err)}`)
      return false
    }
    this.proc = child
    child.on('error', (err) => {
      this.log(`sidecar error: ${String(err?.message ?? err)}`)
      if (this.proc === child) this.proc = null
      this._rejectAll(new Error('sidecar failed: ' + String(err?.message ?? err)))
    })
    child.on('exit', (code) => {
      if (this.proc === child) this.proc = null
      this.log(`sidecar exited (${code})`)
      this._rejectAll(new Error('sidecar exited'))
      this.emit('exit', code)
    })
    child.stdin.on('error', () => {})
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity })
    rl.on('line', (line) => {
      const text = line.trim()
      if (!text) return
      let msg
      try { msg = JSON.parse(text) } catch { return }
      if (msg && msg.id && this._pending.has(msg.id)) {
        const pending = this._pending.get(msg.id)
        this._pending.delete(msg.id)
        if (msg.type === 'error' || msg.ok === false) pending.reject(new Error(String(msg.message || msg.error || 'sidecar error')))
        else pending.resolve(msg)
        return
      }
      this.emit('message', msg)
    })
    child.stderr.on('data', (chunk) => {
      const s = String(chunk).trim()
      if (s) this.log(`sidecar stderr: ${s.slice(0, 300)}`)
    })
    return true
  }

  _rejectAll(err) {
    for (const [, pending] of this._pending) pending.reject(err)
    this._pending.clear()
  }

  send(obj) {
    if (!this.proc || !this.proc.stdin || !this.proc.stdin.writable) return false
    try {
      this.proc.stdin.write(JSON.stringify(obj) + '\n')
      return true
    } catch {
      return false
    }
  }

  /** 发送带 id 的命令并等待同 id 的回复。 */
  request(cmd, payload = {}, { timeoutMs = 15000 } = {}) {
    if (!this.proc) this.start()
    if (!this.proc) return Promise.reject(new Error('桌面伴侣未运行'))
    const id = `r${++this._seq}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this._pending.delete(id)) reject(new Error(`sidecar ${cmd} 超时`))
      }, timeoutMs)
      this._pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value) },
        reject: (err) => { clearTimeout(timer); reject(err) },
      })
      if (!this.send({ cmd, id, ...payload })) {
        clearTimeout(timer)
        this._pending.delete(id)
        reject(new Error('桌面伴侣未连接'))
      }
    })
  }

  stop() {
    const child = this.proc
    this.proc = null
    if (child) {
      try { child.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n') } catch {}
      try { child.kill() } catch {}
    }
    this._rejectAll(new Error('sidecar stopped'))
  }
}
