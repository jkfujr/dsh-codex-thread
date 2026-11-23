// A turn-complete wait on an idle session must not hold the whole window open: that is just a
// hand-rolled sleep, and it wrongly reports "turn finished" after timing out.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'

const ROOT = join(process.env.TEMP, 'codex-idle-wait')
const HOME = join(ROOT, 'codex-home')
const THREAD = 'dddddddd-eeee-ffff-0000-111111111111'

rmSync(ROOT, { recursive: true, force: true })
mkdirSync(join(HOME, 'sessions', '2026', '11', '23'), { recursive: true })

const at = (ms) => new Date(ms).toISOString()
const rec = (timestamp, type, payload) => JSON.stringify({ timestamp, type, payload })
const frame = (timestamp, type, payloadType) => rec(timestamp, type, { type: payloadType, ...{} })

// One finished turn of ~300s; the session is idle at the end.
const base = Date.now() - 600_000
const segName = `rollout-2026-11-23T01-00-00-${THREAD}.jsonl`
writeFileSync(
  join(HOME, 'sessions', '2026', '11', '23', segName),
  [
    rec(at(base), 'session_meta', { id: THREAD, cwd: 'F:\\Code\\repo', cli_version: 'test' }),
    frame(at(base), 'event_msg', 'task_started'),
    frame(at(base + 300_000), 'event_msg', 'task_complete'),
  ].join('\n') + '\n',
)

process.env.CODEX_HOME = HOME
const tools = {}
apply({
  tools: { register: (d) => { tools[d.name] = d; return () => {} } },
  effect: (f) => { f(); return () => {} },
  get: () => undefined,
})
const exec = { signal: new AbortController().signal, callId: 'w', name: 'w', arguments: {} }

let failures = 0
const check = (ok, label) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`)
  if (!ok) failures++
}

// Case 1: an offset at the top finds the finished turn straight away.
console.log('--- turn-complete from offset 0 (a finished turn is there) ---')
const t1 = Date.now()
const seen = await tools.codex_thread_wait.execute(
  { thread: THREAD, until: 'turn-complete', fromSegment: segName, fromOffset: 0 },
  exec,
)
const took1 = Date.now() - t1
console.log(seen.text.split('\n').slice(0, 3).join('\n'))
console.log(`（${took1} ms，窗口 ${seen.windowMs} ms）\n`)
check(took1 < 10_000, `returns promptly: ${took1} ms`)
check(/turn finished/.test(seen.reason), `reason: ${seen.reason}`)

// Case 2: nothing new at the tail and nothing running. This used to hold the whole window and
// then claim a turn finished. It must conclude quickly instead.
const size = readFileSync(join(HOME, 'sessions', '2026', '11', '23', segName)).length
console.log('--- turn-complete at the tail with nothing running ---')
const t2 = Date.now()
const result = await tools.codex_thread_wait.execute(
  { thread: THREAD, until: 'turn-complete', fromSegment: segName, fromOffset: size },
  exec,
)
const took2 = Date.now() - t2
console.log(result.text.split('\n').slice(0, 4).join('\n'))
console.log(`（${took2} ms，窗口 ${result.windowMs} ms）\n`)

check(took2 < 30_000, `returns in ${took2} ms instead of holding the ${result.windowMs} ms window`)
check(result.stoppedIdle === true, 'flags stoppedIdle')
check(/no turn was running/.test(result.reason), `reason says nothing was running: ${result.reason}`)
check(/Nothing is running/.test(result.text), 'tells the caller there is nothing to wait for')

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
