// The wait window must come from the session's own turn history, not a hardcoded number.
import { mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'

const ROOT = join(process.env.TEMP, 'codex-adaptive-wait')
const HOME = join(ROOT, 'codex-home')
const THREAD = 'cccccccc-dddd-eeee-ffff-000000000000'

rmSync(ROOT, { recursive: true, force: true })
mkdirSync(join(HOME, 'sessions', '2026', '11', '23'), { recursive: true })

const at = (ms) => new Date(ms).toISOString()
const rec = (timestamp, type, payload) => JSON.stringify({ timestamp, type, payload })
const frame = (timestamp, type, payloadType, extra = {}) =>
  rec(timestamp, type, { type: payloadType, ...extra })

// Two finished turns of ~240s each, and the session is idle at the end so a wait returns at
// once instead of holding the window open.
const base = Date.now() - 900_000
const lines = [
  rec(at(base), 'session_meta', { id: THREAD, cwd: 'F:\\Code\\repo', cli_version: 'test' }),
  frame(at(base), 'event_msg', 'task_started'),
  frame(at(base + 240_000), 'event_msg', 'task_complete'),
  frame(at(base + 250_000), 'event_msg', 'task_started'),
  frame(at(base + 490_000), 'event_msg', 'task_complete'),
]
const segName = `rollout-2026-11-23T01-00-00-${THREAD}.jsonl`
writeFileSync(join(HOME, 'sessions', '2026', '11', '23', segName), lines.join('\n') + '\n')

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

// --- activity: short, and not inflated by the long turn history ---
console.log('--- until: activity (default window) ---')
const short = await tools.codex_thread_wait.execute({ thread: THREAD, until: 'activity', timeoutMs: 1200 }, exec)
console.log(short.text.split('\n').slice(0, 3).join('\n'))
check(short.typicalTurnMs === 240_000, 'reports the ~240s typical turn it derived from history')

// --- turn-complete with no timeoutMs: the window must be scaled from history, not 12s ---
console.log('\n--- until: turn-complete (no timeoutMs given) ---')
const long = await tools.codex_thread_wait.execute(
  { thread: THREAD, until: 'turn-complete', fromOffset: 0, fromSegment: segName, settleMs: 0 },
  exec,
)
console.log(long.text.split('\n').slice(0, 4).join('\n'))
check(long.windowMs >= 300_000, `window scaled from history: ${long.windowMs} ms (>= 300s)`)
check(/window:.*recent turns run ~240s/.test(long.text), 'says where the window came from')
check(typeof long.suggestedWaitMs === 'number' && long.suggestedWaitMs >= 30_000, `suggests a data-driven next wait: ${long.suggestedWaitMs} ms`)

// --- an explicit timeoutMs is still honoured, but capped per mode ---
console.log('\n--- explicit timeoutMs ---')
const explicit = await tools.codex_thread_wait.execute({ thread: THREAD, until: 'activity', timeoutMs: 999_999 }, exec)
check(explicit.windowMs <= 120_000, `activity is capped at 120s even when asked for more: ${explicit.windowMs} ms`)
const explicitLong = await tools.codex_thread_wait.execute(
  { thread: THREAD, until: 'turn-complete', fromOffset: 0, fromSegment: segName, timeoutMs: 999_999, settleMs: 0 },
  exec,
)
check(explicitLong.windowMs <= 600_000, `turn-complete is capped at 600s: ${explicitLong.windowMs} ms`)

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
