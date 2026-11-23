// Repro (2): when the segment switches DURING a wait, does the loop keep waiting on the old
// file until timeout?
import { mkdirSync, rmSync, statSync, writeFileSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'

const ROOT = join(process.env.TEMP, 'codex-seg-repro2')
const HOME = join(ROOT, 'codex-home')
const THREAD = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff'
const SEG2 = '99999999-8888-7777-6666-555555555555'

rmSync(ROOT, { recursive: true, force: true })
mkdirSync(join(HOME, 'sessions', '2026', '11', '23'), { recursive: true })

const rec = (type, payload) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload })
const userMsg = (text) => rec('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] })
const started = () => rec('event_msg', { type: 'task_started' })
const meta = () => rec('session_meta', { id: THREAD, cwd: 'F:\\Code\\repo', cli_version: 'test' })

const seg1Path = join(HOME, 'sessions', '2026', '11', '23', `rollout-2026-11-23T01-00-00-${THREAD}.jsonl`)
writeFileSync(seg1Path, [meta(), started(), userMsg('seg1 question')].join('\n') + '\n')

process.env.CODEX_HOME = HOME
const tools = {}
apply({
  tools: { register: (d) => { tools[d.name] = d; return () => {} } },
  effect: (f) => { f(); return () => {} },
  get: () => undefined,
})

const exec = { signal: new AbortController().signal, callId: 'r', name: 'r', arguments: {} }
const seg1Size = statSync(seg1Path).size
console.log(`segment1 = ${seg1Size} bytes; waiting from its end for activity`)

// While wait is running, Codex starts segment 2 and writes a message into it.
const seg2Path = join(HOME, 'sessions', '2026', '11', '23', `rollout-2026-11-23T02-00-00-${THREAD}_${SEG2}.jsonl`)
setTimeout(() => {
  writeFileSync(seg2Path, [meta(), started(), userMsg('SEG2-DURING-WAIT')].join('\n') + '\n')
  const now = new Date()
  utimesSync(seg2Path, now, now)
  const old = new Date(Date.now() - 3600_000)
  utimesSync(seg1Path, old, old)
  console.log('  ...segment 2 written during the wait')
}, 1500)

const t0 = Date.now()
const result = await tools.codex_thread_wait.execute(
  { thread: THREAD, fromOffset: seg1Size, fromSegment: seg1Path.split(/[\\/]/).pop(), until: 'activity', timeoutMs: 8000 },
  exec,
)
const took = Date.now() - t0
console.log(`\n--- wait returned after ${took} ms ---`)
console.log(result.text.split('\n').slice(0, 6).join('\n'))
console.log(`rolled   = ${result.rolled}`)
console.log(`segment  = ${String(result.segment).slice(-44)}`)

let failures = 0
const check = (ok, label) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`)
  if (!ok) failures++
}
check(took < 7000, 'returns before the timeout once the segment moves')
check(result.messages.some((m) => m.text.includes('SEG2-DURING-WAIT')), 'reads the message written into the new segment')
check(String(result.segment).includes(SEG2), 'reports the new segment')
check(result.rolled === true, 'flags rolled')
console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)

