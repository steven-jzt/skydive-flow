// One-off verification: spawn sidecar, move cursor via action, screenshot desktop to see the overlay, quit.
import { spawn } from 'node:child_process'
import { writeFileSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const exe = fileURLToPath(new URL('../plugin/native/SkydiveOverlay.exe', import.meta.url))
const outDir = fileURLToPath(new URL('./out/', import.meta.url))
mkdirSync(outDir, { recursive: true })
const child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
let buffer = ''
let moved = false
let captured = false
let finished = false
const done = (code) => { if (finished) return; finished = true; clearTimeout(t); console.log('exit', code); process.exit(code) }
const t = setTimeout(() => { console.error('TIMEOUT'); child.kill(); done(1) }, 20000)

function cursor() {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command', 'Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; Write-Output ("{0},{1}" -f $p.X,$p.Y)'], { encoding: 'utf8' }).trim()
    return out
  } catch (e) { return 'ERR ' + e.message }
}

child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buffer += chunk
  let idx
  while ((idx = buffer.indexOf('\n')) !== -1) {
    const line = buffer.slice(0, idx).trim(); buffer = buffer.slice(idx + 1)
    if (!line) continue
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type === 'hello') {
      console.log('hello', JSON.stringify(msg.screen))
      child.stdin.write(JSON.stringify({ cmd: 'action', id: 'mv', action: { kind: 'move', x: 200, y: 200 } }) + '\n')
    } else if (msg.type === 'result' && msg.id === 'mv') {
      moved = true
      console.log('move result ok=', msg.ok, 'cursor now=', cursor(), 'expected=512,320')
      console.log('capturing frame...')
      child.stdin.write(JSON.stringify({ cmd: 'capture_frame', id: 'shot' }) + '\n')
    } else if (msg.type === 'frame' && msg.id === 'shot') {
      const file = outDir + 'overlay-check.jpg'
      writeFileSync(file, Buffer.from(String(msg.jpeg || ''), 'base64'))
      console.log('saved', file, msg.w, 'x', msg.h)
      captured = true
      child.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n')
    } else if (msg.type === 'log') console.log('log:', msg.message)
    else if (msg.type === 'error') console.log('error:', msg.message)
  }
})
child.stderr.on('data', (d) => console.log('stderr:', String(d).trim().slice(0, 200)))
child.on('exit', (code) => { console.log('children result:', { moved, captured }); done(moved && captured ? 0 : 1) })
