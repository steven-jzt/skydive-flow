// Dev-test: capture one screenshot through the sidecar and save it as a JPEG file.
// Usage: node tools/capture-shot.mjs <out.jpg> [exePath]
import { spawn } from 'node:child_process'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'

const outFile = resolve(process.argv[2] || 'tools/out/capture.jpg')
const exe = process.argv[3] || resolve(homedir(), '.dsh-skydive-flow', 'bin', 'SkydiveOverlay.exe')
mkdirSync(dirname(outFile), { recursive: true })
const child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
let buf = ''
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
      child.stdin.write(JSON.stringify({ cmd: 'capture_frame', id: 'shot' }) + '\n')
    } else if (msg.type === 'frame' && msg.id === 'shot') {
      writeFileSync(outFile, Buffer.from(String(msg.jpeg || ''), 'base64'))
      console.log('saved', outFile, msg.w + 'x' + msg.h)
      child.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n')
    } else if (msg.type === 'log' && !/hotkeys|mic started/.test(msg.message)) {
      console.log('log:', msg.message)
    } else if (msg.type === 'error') {
      console.log('error:', msg.message)
    }
  }
})
child.on('exit', (code) => { clearTimeout(timer); process.exit(code === 0 ? 0 : 1) })
