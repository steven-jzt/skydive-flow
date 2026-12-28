// Dev-test: enable continuous frame streaming on a sidecar and count unsolicited frame messages.
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const exe = process.argv[2] || fileURLToPath(new URL('../plugin/native/SkydiveOverlay.exe', import.meta.url))
const child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
let buf = ''
let frames = 0
let started = Date.now()
let firstFrameAt = 0
const timer = setTimeout(() => { console.error('TIMEOUT'); child.kill(); process.exit(1) }, 15000)
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buf += chunk
  let i
  while ((i = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
    if (!line) continue
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type === 'hello') {
      child.stdin.write(JSON.stringify({ cmd: 'stream_frames', id: 'fs', on: true, fps: 1 }) + '\n')
      started = Date.now()
    } else if (msg.type === 'result' && msg.id === 'fs') {
      console.log('stream_frames ack ok=', msg.ok)
    } else if (msg.type === 'frame' && msg.stream) {
      frames++
      if (!firstFrameAt) firstFrameAt = Date.now()
      if (frames <= 3) console.log('frame', frames, msg.w + 'x' + msg.h, 'jpegBytes=' + Math.floor(String(msg.jpeg || '').length * 3 / 4), 'dt=' + (Date.now() - started) + 'ms')
    } else if (msg.type === 'log' && !/hotkeys|mic started/.test(msg.message)) {
      console.log('log:', msg.message)
    } else if (msg.type === 'error') {
      console.log('error:', msg.message)
    }
  }
})
setTimeout(() => {
  child.stdin.write(JSON.stringify({ cmd: 'stream_frames', id: 'fs2', on: false }) + '\n')
  console.log('frames in ~3.2s:', frames, 'firstFrameAfter=' + (firstFrameAt ? firstFrameAt - started : -1) + 'ms')
  child.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n')
}, 3400)
child.on('exit', (code) => { clearTimeout(timer); console.log('exit', code); process.exit(frames >= 2 ? 0 : 1) })
