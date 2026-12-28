// Dev-test: feed a WAV into the sidecar VAD without touching the microphone and print what it emits.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const exe = process.argv[2] || fileURLToPath(new URL('../plugin/native/SkydiveOverlay.exe', import.meta.url))
const wav = process.argv[3] || fileURLToPath(new URL('./out/voice-cmd.wav', import.meta.url))
const child = spawn(exe, [], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
let buf = ''
let audios = 0
let partials = 0
let logs = 0
const seenPartialMs = []
const t = setTimeout(() => { console.error('TIMEOUT'); child.kill(); process.exit(1) }, 15000)
child.stdout.setEncoding('utf8')
child.stdout.on('data', (chunk) => {
  buf += chunk
  let i
  while ((i = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
    if (!line) continue
    let msg; try { msg = JSON.parse(line) } catch { continue }
    if (msg.type === 'hello') {
      console.log('hello; feeding', (readFileSync(wav).length), 'bytes')
      child.stdin.write(JSON.stringify({ cmd: 'feed_wav', id: 'feed1', wav: readFileSync(wav).toString('base64') }) + '\n')
    } else if (msg.type === 'result' && msg.id === 'feed1') {
      console.log('feed_wav result ok=', msg.ok)
    } else if (msg.type === 'audio') {
      audios++
      console.log('AUDIO emsg ms=', msg.ms, 'bytes=', Math.floor(String(msg.wav || '').length * 3 / 4))
    } else if (msg.type === 'audio_partial') {
      partials++
      seenPartialMs.push(msg.ms)
      console.log('PARTIAL ms=', msg.ms, 'bytes=', Math.floor(String(msg.wav || '').length * 3 / 4), 'utt=', msg.utt)
    } else if (msg.type === 'log') {
      logs++
      if (!/hotkeys|mic started/.test(msg.message)) console.log('log:', msg.message)
    } else if (msg.type === 'error') {
      console.log('error:', msg.message)
    }
  }
})
child.stderr.on('data', (d) => console.log('stderr:', String(d).trim().slice(0, 200)))
child.on('exit', (code) => { clearTimeout(t); console.log('exit', code, 'audios=' + audios, 'partials=' + partials, 'partialMs=' + seenPartialMs.join(',')); process.exit(audios > 0 && partials > 0 ? 0 : 1) })
setTimeout(() => { try { child.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n') } catch {} }, 7000)
