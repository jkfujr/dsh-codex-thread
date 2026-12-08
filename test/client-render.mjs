// Render the client row with a stub React, so the parsing and layout can be checked
// without a browser. Verifies what each codex_thread_* call looks like in the transcript.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const CLIENT = join(import.meta.dirname, '..', 'client.js')

let captured
globalThis.window = { __ModuleLoader__: { load: (options) => { captured = options } } }
// Evaluate the client module in this process; it only touches window.__ModuleLoader__.
new Function('window', readFileSync(CLIENT, 'utf8'))(globalThis.window)

if (!captured || captured.id !== '@local/dsh-codex-thread') {
  console.log(`FAIL module did not register as @local/dsh-codex-thread (got ${captured?.id})`)
  process.exit(1)
}

// Minimal React: elements are plain objects; text children stay strings.
const React = {
  createElement(type, props, ...children) {
    return { type, props: props ?? {}, children: children.flat() }
  },
}

const registrations = []
const module = captured.factory((name) => {
  if (name !== 'react') throw new Error(`unexpected require(${name})`)
  return React
})
module.apply({
  slots: {
    inject(_slot, callback) { callback() },
    register(options, component) { registrations.push({ options, component }) },
  },
})

let failures = 0
const check = (ok, label) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`)
  if (!ok) failures++
}

check(registrations.length === 7, `registers every wire name (${registrations.length})`)
check(
  registrations.every((r) => r.options.name === 'tool.call.toolview'),
  'all registrations target tool.call.toolview',
)

const byKey = new Map(registrations.map((r) => [r.options.key, r.component]))
const flat = (node, out = []) => {
  if (node === null || node === undefined) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { for (const child of node) flat(child, out); return out }
  flat(node.children, out)
  return out
}
const textOf = (node) => flat(node).join(' ')

/** Build the props a settled call receives, from a recorded result text. */
const settled = (toolName, args, text, { isError = false, error } = {}) => ({
  toolName,
  phase: 'result',
  callId: 'call-1',
  cwd: 'F:\\Code\\DSH',
  useDisclosure: () => ({ expanded: false, setExpanded() {}, toggle() {} }),
  block: {
    name: toolName,
    args: { text: (key) => args[key] },
    argsRaw: JSON.stringify(args),
    content: [{ type: 'text', text }],
    isError,
    error,
  },
})

/** And the props a call receives while it is still running. */
const running = (toolName, args) => ({
  toolName,
  phase: 'start',
  callId: 'call-2',
  cwd: 'F:\\Code\\DSH',
  useDisclosure: () => ({ expanded: false, setExpanded() {}, toggle() {} }),
  block: { name: toolName, args: { text: (key) => args[key] }, argsRaw: JSON.stringify(args) },
})

const render = (component, props) => textOf(component(props))

// --- wait: finished ---
const waitDone = render(byKey.get('codex_thread_wait'), settled('codex_thread_wait', {
  thread: 'codex://threads/01a1f3ac-d166-73f0-aaca-fe7c57365c05',
}, [
  'Thread 01a1f3ac-d166-73f0-aaca-fe7c57365c05: idle (last turn boundary 23:58:37)',
  '  waited:  2165 ms — turn finished',
  '  window:  360000 ms (from this session: recent turns run ~240s)',
  '  segment: rollout-2026-11-23T05-09-57-01a1f3ac-d166.jsonl',
  '  from:    0 → 424 of 424 bytes',
  '',
  'New messages (1):',
].join('\n')))
console.log(`\nwait(done): ${waitDone}`)
check(waitDone.includes('01a1f3ac'), 'wait shows the short thread id')
check(waitDone.includes('已完成'), 'wait says the turn finished')
check(waitDone.includes('2.2s'), 'wait shows elapsed time')

// --- wait: nothing was running ---
const waitIdle = render(byKey.get('codex_thread_wait'), settled('codex_thread_wait', {
  thread: '01a1f3ac-d166-73f0-aaca-fe7c57365c05',
}, [
  'Thread 01a1f3ac-d166-73f0-aaca-fe7c57365c05: idle (last turn boundary 21:14:34)',
  '  waited:  5677 ms — no turn was running, so there was nothing to wait for',
  '  window:  450000 ms (from this session: recent turns run ~300s)',
].join('\n')))
console.log(`\nwait(idle): ${waitIdle}`)
check(waitIdle.includes('没有在跑'), 'idle wait is distinguished from a finished turn')
check(!waitIdle.includes('已完成'), 'idle wait does not claim completion')

// --- wait: timed out, with a rollover ---
const waitTimeout = render(byKey.get('codex_thread_wait'), settled('codex_thread_wait', {
  thread: '01a1f3ac-d166-73f0-aaca-fe7c57365c05',
}, [
  'Thread 01a1f3ac: running (last turn boundary 00:18:34)',
  '  waited:  120611 ms — timed out',
  '  window:  120000 ms',
  '  segment: rollout-x.jsonl (the offset belonged to an older segment; this one was read from its start)',
  '  followed: 2 segments: a → b',
].join('\n')))
console.log(`\nwait(timeout): ${waitTimeout}`)
check(waitTimeout.includes('超时'), 'timeout is shown as a warning')
check(waitTimeout.includes('跨段'), 'a rollover is visible')
check(waitTimeout.includes('跟了2段'), 'followed segments are visible')

// --- wait: still running ---
const waitRunning = render(byKey.get('codex_thread_wait'), running('codex_thread_wait', {
  thread: '01a1f3ac-d166-73f0-aaca-fe7c57365c05',
}))
console.log(`\nwait(running): ${waitRunning}`)
check(waitRunning.includes('等待中'), 'a running wait says it is waiting')

// --- read ---
const readText = render(byKey.get('codex_thread_read'), settled('codex_thread_read', {
  thread: '01a1f3ac-d166-73f0-aaca-fe7c57365c05',
}, [
  'Codex thread 01a1f3ac-d166-73f0-aaca-fe7c57365c05 — 逐步审查并优化项目',
  '  cwd:      F:\\Code\\code_项目\\LSP模块整合',
  '  model:    gpt-6.2-sol (effort max)',
  '  origin:   Codex Desktop / cli 0.171.0-alpha.13',
  '  state:    running (last turn boundary 04:53:30)',
  '  segment:  rollout-y.jsonl (1 of 3; the newest write wins)',
].join('\n')))
console.log(`\nread: ${readText}`)
check(readText.includes('gpt-6.2-sol'), 'read shows the model')
check(readText.includes('跑着'), 'read shows a running state')
check(readText.includes('3段'), 'read shows the segment count')

// --- send: queued ---
const sendQueued = render(byKey.get('codex_thread_send'), settled('codex_thread_send', {
  thread: '01a1f3ac-d166-73f0-aaca-fe7c57365c05',
  message: '按上一轮结论，开始 T2.4',
}, [
  'Queued the instruction in Codex thread 01a1f3ac-d166-73f0-aaca-fe7c57365c05.',
  '  queueId: 01a1f3c2-6418-79f2-8423-76ff244c3554',
].join('\n')))
console.log(`\nsend(queued): ${sendQueued}`)
check(sendQueued.includes('按上一轮结论'), 'send shows the instruction first line')
check(sendQueued.includes('排队'), 'send shows queued delivery')

// --- send: owned turn ---
const sendTurn = render(byKey.get('codex_thread_send'), settled('codex_thread_send', {
  thread: '01a1f3ac-d166-73f0-aaca-fe7c57365c05',
  message: 'do the thing',
}, 'Sent to Codex thread 01a1f3ac as an owned turn (taskId codex-turn-1).'))
check(sendTurn.includes('接管'), 'send shows an owned turn')

// --- send: unacknowledged ---
const sendUnack = render(byKey.get('codex_thread_send'), settled('codex_thread_send', {
  thread: '01a1f3ac-d166-73f0-aaca-fe7c57365c05',
  message: 'do the thing',
}, 'Codex did not acknowledge the turn within 8s; the child was killed.'))
check(sendUnack.includes('未确认'), 'send shows an unacknowledged turn')

// --- review ---
const review = render(byKey.get('codex_thread_review'), settled('codex_thread_review', {
  thread: '01a1f3ac-d166-73f0-aaca-fe7c57365c05',
  summary: '把 cards.rs 的节点过滤改成按 node_id',
  focus: 'correctness',
}, 'Review started on Codex thread 01a1f3ac (taskId codex-turn-9).'))
console.log(`\nreview: ${review}`)
check(review.includes('cards.rs'), 'review shows the summary first line')
check(review.includes('correctness'), 'review shows its focus')

// --- error ---
const errored = render(byKey.get('codex_thread_wait'), settled('codex_thread_wait', {
  thread: '01a1f3ac-d166-73f0-aaca-fe7c57365c05',
}, 'codex-thread: thread has no recorded rollout', { isError: true, error: { name: 'Error', reason: 'no rollout' } }))
console.log(`\nerror: ${errored}`)
check(errored.includes('no rollout'), 'an error surfaces its reason')

// --- new ---
const created = render(byKey.get('codex_thread_new'), settled('codex_thread_new', {
  prompt: '审查 F:\\Code\\proj 的构建脚本',
}, 'Created Codex thread 01a20518-2337-71f3-90c0-1055d7369f3e.'))
console.log(`\nnew: ${created}`)
check(created.includes('审查'), 'new shows the prompt first line')
check(created.includes('01a20518'), 'new shows the new thread id')

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : `${failures} CHECK(S) FAILED`}`)
process.exit(failures === 0 ? 0 : 1)
