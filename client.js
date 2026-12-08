/**
 * Client half of dsh-codex-thread: one compact row per codex_thread_* call.
 *
 * The Host half writes fixed-format text, so this view parses that text rather than
 * re-deriving state. Everything it shows is data the Host already reported — turn state,
 * reason, window, segment, rolled — laid out so a waiting call, a finished one, and one that
 * silently did nothing cannot be confused at a glance.
 */

/** State → theme token. Idle is not success, and "timed out" is not a failure. */
const TONE = {
  running: 'var(--dsw-alias-brand-primary)',
  done: 'var(--dsw-alias-state-success-primary)',
  warn: 'var(--dsw-alias-state-warn-primary)',
  error: 'var(--dsw-alias-state-error-primary)',
  muted: 'var(--dsw-alias-state-idle-primary)',
}

const LABEL = (name) => `var(--dsw-alias-label-${name})`
const BORDER = 'var(--dsw-alias-border-l1)'

const ICON = {
  codex_thread_wait: '⏱',
  codex_thread_read: '⌕',
  codex_thread_send: '➤',
  codex_thread_review: '✎',
  codex_thread_new: '＋',
  codex_thread_list: '≡',
  codex_thread_cancel: '⊗',
}

const VIEWS = [
  'codex_thread_wait',
  'codex_thread_read',
  'codex_thread_send',
  'codex_thread_review',
  'codex_thread_new',
  'codex_thread_list',
  'codex_thread_cancel',
]

const THREAD_RE = /[0-9a-f]{8}-[0-9a-f]{4}/

/** A thread reference as the eight hex digits a human can actually scan. */
function shortRef(value) {
  const text = String(value ?? '')
  const match = THREAD_RE.exec(text)
  if (match) return match[0].slice(0, 8)
  const tail = text.split(/[\\/]/).pop() ?? text
  if (tail.length <= 20) return tail
  return `${tail.slice(0, 18)}…`
}

/** First non-empty line, clipped, for a title taken from an argument. */
function firstLine(value, max = 48) {
  const text = String(value ?? '').split('\n').map((line) => line.trim()).filter(Boolean)[0] ?? ''
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function seconds(ms) {
  if (!Number.isFinite(ms)) return undefined
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`
  const minutes = Math.floor(ms / 60_000)
  const rest = Math.round((ms % 60_000) / 1000)
  return rest === 0 ? `${minutes}m` : `${minutes}m${rest}s`
}

/**
 * The Host prints `  key:  value` lines. Read those, plus the `waited/window/segment`
 * lines that carry the interesting numbers.
 */
function readFields(text) {
  const fields = {}
  for (const line of String(text ?? '').split('\n')) {
    const waited = /^\s+waited:\s+(\d+)\s+ms\s+—\s+(.+)$/.exec(line)
    if (waited) {
      fields.waitedMs = Number(waited[1])
      fields.reason = waited[2].trim()
      continue
    }
    const window = /^\s+window:\s+(\d+)\s+ms/.exec(line)
    if (window) {
      fields.windowMs = Number(window[1])
      continue
    }
    const followed = /^\s+followed:\s+(\d+) segments?/.exec(line)
    if (followed) {
      fields.followedCount = Number(followed[1])
      continue
    }
    const pair = /^\s{2}([a-z][a-z]*):\s+(.+)$/.exec(line)
    if (pair) fields[pair[1]] = pair[2].trim()
  }
  return fields
}

function resultText(block) {
  const parts = []
  for (const item of block?.content ?? []) {
    if (item && item.type === 'text' && typeof item.text === 'string') parts.push(item.text)
  }
  return parts.join('\n')
}

/** The argument value of one field, tolerating an argument stream that is still arriving. */
function arg(block, key) {
  try {
    return block?.args?.text?.(key)
  } catch {
    return undefined
  }
}

/** What one call should say, derived from its stage and its tool name. */
function describe(props) {
  const { toolName, phase, block } = props
  const settled = phase === 'result'
  const failed = settled && block?.isError === true
  const fields = settled ? readFields(resultText(block)) : {}
  const thread = shortRef(arg(block, 'thread'))

  let title = ICON[toolName] ?? '•'
  let subject = thread
  let tone = settled ? TONE.muted : TONE.running
  let right
  const badges = []
  const badge = (key, value, label) => badges.push({ key, value, label })

  if (failed) {
    tone = TONE.error
    badge('error', TONE.error, block?.error?.reason ?? block?.error?.name ?? 'failed')
  }

  if (toolName === 'codex_thread_wait') {
    if (!settled) {
      right = '等待中'
    } else {
      const reason = fields.reason ?? ''
      if (/no turn was running/.test(reason)) {
        tone = TONE.muted
        badge('idle', TONE.muted, '没有在跑')
      } else if (/turn finished/.test(reason)) {
        tone = TONE.done
        badge('done', TONE.done, '已完成')
      } else if (/still working/.test(reason)) {
        tone = TONE.running
        badge('working', TONE.running, '仍在跑')
      } else if (/timed out/.test(reason)) {
        tone = TONE.warn
        badge('timeout', TONE.warn, '超时')
      } else if (/cancelled/.test(reason)) {
        tone = TONE.muted
        badge('cancel', TONE.muted, '已取消')
      }
      const segment = fields.segment ?? ''
      if (/offset belonged to an older segment/.test(segment)) badge('rolled', TONE.warn, '跨段')
      if (fields.followedCount > 1) badge('followed', TONE.warn, `跟了${fields.followedCount}段`)
      const waited = seconds(fields.waitedMs)
      const window = seconds(fields.windowMs)
      right = waited ? (window ? `${waited} / ${window}` : waited) : undefined
    }
  } else if (toolName === 'codex_thread_read') {
    const state = fields.state ?? ''
    if (/^running/.test(state)) {
      tone = TONE.running
      badge('running', TONE.running, '跑着')
    } else if (/^idle/.test(state)) {
      tone = TONE.done
      badge('idle', TONE.done, '空闲')
    }
    const model = fields.model
    if (model && model !== '(unknown)') {
      const parsed = /^(\S+)(?:\s+\(effort\s+([^)]+)\))?/.exec(model)
      const name = parsed?.[1] ?? model
      badge('model', undefined, name.length > 18 ? `${name.slice(0, 17)}…` : name)
      if (parsed?.[2]) badge('effort', TONE.warn, parsed[2])
    }
    const segment = fields.segment
    if (segment) {
      const count = /\(1 of (\d+)/.exec(segment)
      if (count && Number(count[1]) > 1) badge('seg', undefined, `${count[1]}段`)
    }
  } else if (toolName === 'codex_thread_send' || toolName === 'codex_thread_review') {
    const summary = toolName === 'codex_thread_review' ? arg(block, 'summary') : arg(block, 'message')
    subject = firstLine(summary, 54) || thread
    if (settled) {
      const text = resultText(block)
      if (/as an owned turn/.test(text)) {
        tone = TONE.running
        badge('turn', TONE.running, '接管')
      } else if (/did not acknowledge/.test(text)) {
        tone = TONE.warn
        badge('unack', TONE.warn, '未确认')
      } else if (/queued/i.test(text)) {
        tone = TONE.warn
        badge('queued', TONE.warn, '排队')
      }
      if (toolName === 'codex_thread_review') {
        const focus = arg(block, 'focus')
        if (focus) badge('focus', undefined, focus)
      }
    }
  } else if (toolName === 'codex_thread_new') {
    subject = firstLine(arg(block, 'prompt'), 54) || '(new session)'
    if (settled) {
      tone = TONE.done
      const id = THREAD_RE.exec(resultText(block))
      if (id) badge('id', TONE.done, id[0].slice(0, 8))
    }
  } else if (toolName === 'codex_thread_list') {
    subject = 'Codex 会话'
  } else if (toolName === 'codex_thread_cancel') {
    subject = thread
  }

  return { title, subject, badges, tone, right, fields }
}

window.__ModuleLoader__.load({
  id: '@local/dsh-codex-thread',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    function Row(props) {
      const disclosure = props.useDisclosure()
      const info = describe(props)
      const settled = props.phase === 'result'
      const detail = settled ? resultText(props.block) : (props.block?.argsRaw ?? '')

      const children = [
        h('span', {
          key: 'dot',
          style: {
            width: 8, height: 8, borderRadius: '50%',
            background: info.tone, flex: '0 0 auto',
          },
        }),
        h('span', {
          key: 'icon',
          style: { flex: '0 0 auto', color: LABEL('secondary'), fontSize: 12 },
        }, info.title),
        h('span', {
          key: 'subject',
          style: {
            minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis',
            whiteSpace: 'nowrap', color: LABEL('primary'), fontSize: 12,
          },
        }, info.subject),
      ]

      for (const item of info.badges) {
        children.push(h('span', {
          key: `badge-${item.key}`,
          style: {
            flex: '0 0 auto', fontSize: 11, lineHeight: '16px', padding: '0 6px',
            borderRadius: 999, border: `1px solid ${BORDER}`,
            color: item.value ?? LABEL('secondary'), whiteSpace: 'nowrap',
          },
        }, item.label))
      }

      children.push(h('span', { key: 'spacer', style: { flex: '1 1 auto' } }))

      if (info.right) {
        children.push(h('span', {
          key: 'right',
          style: {
            flex: '0 0 auto', fontSize: 11, color: LABEL('secondary'),
            fontVariantNumeric: 'tabular-nums',
          },
        }, info.right))
      }

      children.push(h('span', {
        key: 'chevron',
        style: { flex: '0 0 auto', fontSize: 10, color: LABEL('secondary') },
      }, disclosure.expanded ? '▾' : '▸'))

      const head = h('div', {
        onClick: disclosure.toggle,
        role: 'button',
        tabIndex: 0,
        style: {
          display: 'flex', alignItems: 'center', gap: 6,
          minWidth: 0, cursor: 'pointer', lineHeight: '20px',
        },
      }, children)

      if (!disclosure.expanded || !detail) return head

      return h('div', { style: { minWidth: 0 } }, [
        head,
        h('div', {
          key: 'detail',
          style: {
            marginTop: 4, marginLeft: 14, paddingLeft: 8,
            borderLeft: `2px solid ${BORDER}`,
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: 11, lineHeight: '16px', whiteSpace: 'pre-wrap',
            wordBreak: 'break-word', color: LABEL('secondary'),
            maxHeight: 260, overflow: 'auto',
          },
        }, detail.length > 8000 ? `${detail.slice(0, 8000)}\n… (${detail.length} chars)` : detail),
      ])
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        for (const key of VIEWS) {
          ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
            name: 'tool.call.toolview',
            key,
          }, Row))
        }
      },
    }
  },
})
