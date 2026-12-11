import { useState, type SyntheticEvent } from 'react'
import { useSettings } from '../../services/settings.js'

type TraceEvent = {
  kind?: string
  model?: string
  intent?: string
  evidence?: string
  queries?: string[]
  engine?: string
  query?: string
  call?: string
  url?: string
  ms?: number
  failed?: boolean
  error?: string
  tokens?: { in?: number; out?: number }
}

type Trace = { events?: TraceEvent[] }

const KINDS = new Set(['classifier', 'plan', 'search', 'page', 'model'])

/** One line per component, enough to see which stage went wrong. */
const describe = (event: TraceEvent): string => {
  switch (event.kind) {
    case 'classifier':
      return [event.model, event.intent, event.evidence, (event.queries || []).join(' / ')]
        .filter(Boolean)
        .join(' · ')
    case 'plan':
      return [event.model ? `by ${event.model}` : '', (event.queries || []).join(' / ')]
        .filter(Boolean)
        .join(' · ')
    case 'search':
      return [event.engine, event.query, event.failed ? `failed: ${event.error || ''}` : `${event.ms || 0} ms`]
        .filter(Boolean)
        .join(' · ')
    case 'page':
      return [event.url, event.ms ? `${event.ms} ms` : ''].filter(Boolean).join(' · ')
    case 'model':
      return [
        event.call,
        event.model,
        event.tokens ? `${event.tokens.in || 0}→${event.tokens.out || 0}` : '',
        event.ms ? `${Math.round(event.ms)} ms` : '',
      ]
        .filter(Boolean)
        .join(' · ')
    default:
      return JSON.stringify(event).slice(0, 300)
  }
}

/**
 * What each stage produced, under the answer. The data is the turn's own trace,
 * fetched only when the disclosure is opened.
 */
export const TracePanel = ({ messageId, requestId }: { messageId: string; requestId?: string }) => {
  const [trace, setTrace] = useState<Trace | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const load = async () => {
    if (trace || loading) return
    setLoading(true)
    try {
      const apiKey = useSettings.getState().apiKey
      // Traces are keyed by the turn's request id, not by this client's
      // message id — the two are different random ids for local messages.
      const traceId = requestId || messageId
      const response = await fetch(`/v1/debug/trace/${encodeURIComponent(traceId)}`, {
        headers: apiKey ? { authorization: `Bearer ${apiKey}` } : undefined,
        cache: 'no-store',
      })
      if (!response.ok) throw new Error(`trace unavailable (${response.status})`)
      setTrace((await response.json()) as Trace)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }

  const onToggle = (event: SyntheticEvent<HTMLDetailsElement>) => {
    if (event.currentTarget.open) void load()
  }

  const events = (trace?.events || []).filter((event) => KINDS.has(event.kind || ''))

  return (
    <details
      onToggle={onToggle}
      style={{
        marginTop: 8,
        fontFamily: 'var(--ds-font-family-code)',
        fontSize: 11,
        color: 'var(--ds-text-secondary, #5d6577)',
      }}
    >
      <summary style={{ cursor: 'pointer', userSelect: 'none' }}>Components</summary>
      {loading ? <div style={{ padding: '6px 0' }}>Loading…</div> : null}
      {error ? <div style={{ padding: '6px 0' }}>{error}</div> : null}
      {events.map((event, index) => (
        <div key={`${event.kind}-${index}`} style={{ display: 'flex', gap: 8, padding: '4px 0' }}>
          <strong style={{ minWidth: 64, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
            {event.kind}
          </strong>
          <span style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{describe(event)}</span>
        </div>
      ))}
    </details>
  )
}
