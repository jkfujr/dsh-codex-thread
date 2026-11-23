// Repro: the two silent-message-loss edges in codex_thread_wait across rollout segments.
//
// A DSH thread's rollouts live under $CODEX_HOME/sessions/** as
//   rollout-<ts>-<threadId>.jsonl            (segment 1)
//   rollout-<ts>-<threadId>_<segmentId>.jsonl (later segments)
// The bug reports:
//   (1) after the session continues into segment 2, if segment 2 is already LONGER than the
//       caller's stale fromOffset, wait keeps that offset and skips segment 2's beginning,
//       without flagging rolled.
//   (2) when the segment switches during a wait, the loop keeps waiting on the old file
//       until it times out.
import { mkdirSync, rmSync, statSync, writeFileSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { apply } from '../index.js'

const ROOT = join(process.env.TEMP, 'codex-seg-repro')
const HOME = join(ROOT, 'codex-home')
const THREAD = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const SEG2 = 'ffffffff-1111-2222-3333-444444444444'

rmSync(ROOT, { recursive: true, force: true })
mkdirSync(join(HOME, 'sessions', '2026', '11', '23'), { recursive: true })

const rec = (type, payload) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload })
const userMsg = (text) =>
  rec('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] })
const asstMsg = (text) =>
  rec('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
const started = () => rec('event_msg', { type: 'task_started' })
const complete = () => rec('event_msg', { type: 'task_complete' })
const meta = (cwd) => rec('session_meta', { id: THREAD, cwd, cli_version: 'test' })

function writeSeg(name, lines) {
  const path = join(HOME, 'sessions', '2026', '11', '23', name)
  writeFileSync(path, lines.join('\n') + '\n')
  return path
}

// Segment 1: short. Segment 2: long enough to exceed any stale offset we hand in.
const seg1 = writeSeg(`rollout-2026-11-23T01-00-00-${THREAD}.jsonl`, [
  meta('F:\\Code\\repo'),
  started(),
  userMsg('first question'),
  asstMsg('first answer'),
  complete(),
])
const seg2Lines = [meta('F:\\Code\\repo'), started(), userMsg('SEG2-FIRST-QUESTION')]
for (let i = 0; i < 40; i++) seg2Lines.push(asstMsg(`seg2 filler ${i} ${'x'.repeat(200)}`))
seg2Lines.push(complete())
const seg2Path = writeSeg(`rollout-2026-11-23T02-00-00-${THREAD}_${SEG2}.jsonl`, seg2Lines)

// Segment 1 must look older, segment 2 newer, so activeRollout picks segment 2.
const old = new Date(Date.now() - 3600_000)
const now = new Date()
utimesSync(seg1, old, old)
utimesSync(seg2Path, now, now)

process.env.CODEX_HOME = HOME
const tools = {}
apply({
  tools: { register: (d) => { tools[d.name] = d; return () => {} } },
  effect: (f) => { f(); return () => {} },
  get: () => undefined,
})

const exec = { signal: new AbortController().signal, callId: 'r', name: 'r', arguments: {} }
const seg1Size = statSync(seg1).size
const seg2Size = statSync(seg2Path).size
const seg1Name = seg1.split(/[\\/]/).pop()
const seg2Name = seg2Path.split(/[\\/]/).pop()
console.log(`segment1 = ${seg1Size} bytes, segment2 = ${seg2Size} bytes`)
console.log(`stale offset = segment1's end (${seg1Size}), which is inside segment2 — the "offset > size" guard cannot fire.`)
console.log(`segment2's opening question sits before that offset, so it is what a caller would lose.\n`)

let failures = 0
const check = (ok, label) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`)
  if (!ok) failures++
}

// --- Case A: the caller pairs the offset with its segment, as the contract asks. ---
console.log('--- case A: fromSegment given ---')
const result = await tools.codex_thread_wait.execute(
  { thread: THREAD, fromOffset: seg1Size, fromSegment: seg1Name, until: 'activity', timeoutMs: 1500 },
  exec,
)
console.log(result.text.split('\n').slice(0, 6).join('\n'))
console.log(`rolled=${result.rolled} segment=${String(result.segment).slice(-44)}\n`)
check(result.messages.some((m) => m.text.includes('SEG2-FIRST-QUESTION')), 'A: reads the new segment from its start')
check(result.rolled === true, 'A: flags rolled')
check(result.segment === seg2Name, 'A: reports the new segment')
check(result.nextSegment === seg2Name && typeof result.nextOffset === 'number', 'A: returns a matching nextSegment/nextOffset pair')

// --- Case B: no fromSegment. A rollover is then undetectable; the result must say so. ---
console.log('\n--- case B: fromSegment omitted (limitation is reported, not hidden) ---')
const blind = await tools.codex_thread_wait.execute(
  { thread: THREAD, fromOffset: seg1Size, until: 'activity', timeoutMs: 800 },
  exec,
)
check(/no fromSegment was given/.test(blind.text), 'B: warns that a rollover cannot be detected')

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)

