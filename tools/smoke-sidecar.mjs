// Smoke test for the native sidecar: handshake, screen capture, clean quit.
// Usage: node tools/smoke-sidecar.mjs [path-to-exe]
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const exe = process.argv[2] || fileURLToPath(new URL('../plugin/native/SkydiveOverlay.exe', import.meta.url))
const child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
let buffer = ''
let gotFrame = false
let hello = false
let failed = false
const timer = setTimeout(() => { failed = true; console.error('TIMEOUT'); child.kill(); process.exit(1) }, 20000)

child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  let idx
  while ((idx = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, idx).trim()
    buffer = buffer.slice(idx + 1)
    if (!line) continue
    let msg
    try { msg = JSON.parse(line) } catch { console.log('non-json:', line.slice(0, 120)); continue }
    if (msg.type === 'hello') {
      hello = true
      console.log('hello', JSON.stringify(msg.screen))
      child.stdin.write(JSON.stringify({ cmd: 'capture_frame', id: 'smoke-1' }) + '\n')
    } else if (msg.type === 'frame') {
      gotFrame = true
      console.log(`frame id=${msg.id} ${msg.w}x${msg.h} jpegBytes=${Math.floor(String(msg.jpeg || '').length * 3 / 4)} ts=${msg.ts}`)
      child.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n')
    } else if (msg.type === 'log') {
      console.log('log:', msg.message)
    } else if (msg.type === 'error') {
      console.log('error:', msg.message)
    }
  }
})
child.stderr.on('data', (d) => console.log('stderr:', String(d).trim().slice(0, 300)))
child.on('exit', (code) => {
  clearTimeout(timer)
  const ok = hello && gotFrame && !failed
  console.log(ok ? `SMOKE OK (exit ${code})` : `SMOKE FAIL (exit ${code})`)
  process.exit(ok ? 0 : 1)
})
