import { memo, useMemo } from 'react'
import { readCardJson } from './cardJson.js'

/**
 * 引擎写进回答里的 ```flow 块：一步一步的流程卡。
 *
 * 形状（JSON）：
 *   {"title":"HTTPS connection flow","steps":[
 *     {"title":"Your browser","detail":"You enter https://…","icon":"monitor"},
 *     {"title":"TLS handshake begins","detail":"…","pill":true},
 *     {"title":"Server presents its certificate","detail":"…","accent":"green",
 *      "children":[{"title":"Browser validates it","detail":"…","icon":"shield"}]}],
 *    "note":"If validation fails, the browser warns you."}
 *
 * 和 ```map / ```place / ```hours 同一套机制：客户端画，数据坏了退回代码块。
 */
type FlowStep = {
  title: string
  detail?: string
  icon?: string
  accent?: string
  pill?: boolean
  children: FlowStep[]
}

type Flow = { title?: string; steps: FlowStep[]; note?: string }

const readSteps = (value: unknown): FlowStep[] => {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): FlowStep[] => {
    if (!entry || typeof entry !== 'object') return []
    const record = entry as Record<string, unknown>
    const title = typeof record.title === 'string' ? record.title.trim() : ''
    if (!title) return []
    return [
      {
        title,
        detail: typeof record.detail === 'string' ? record.detail.trim() : undefined,
        icon: typeof record.icon === 'string' ? record.icon.trim().toLowerCase() : undefined,
        accent: typeof record.accent === 'string' ? record.accent.trim().toLowerCase() : undefined,
        pill: record.pill === true,
        children: readSteps(record.children),
      },
    ]
  })
}

const readFlow = (value: string): Flow | null => {
  {
    const parsed = readCardJson(value)
    if (!parsed) return null
    const steps = readSteps(parsed.steps)
    if (steps.length === 0) return null
    return {
      title: typeof parsed.title === 'string' ? parsed.title.trim() : undefined,
      steps,
      note: typeof parsed.note === 'string' ? parsed.note.trim() : undefined,
    }
  }
}

/** Stroke icons, one path each. An unknown name gets a dot, never a broken box. */
const ICONS: Record<string, string> = {
  monitor: 'M3 4h18v12H3z M8 20h8 M12 16v4',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M20 20l-4-4',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18',
  lock: 'M6 11h12v9H6z M9 11V8a3 3 0 0 1 6 0v3',
  shield: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z',
  certificate: 'M5 3h14v18l-7-4-7 4z M9 8h6 M9 12h4',
  server: 'M4 4h16v6H4z M4 14h16v6H4z M8 7h.01 M8 17h.01',
  key: 'M14 3a5 5 0 1 1-4 8L4 17v4h4l1-1v-3h3v-3h3a5 5 0 0 0-1-11z',
  check: 'M4 12l5 5L20 6',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21c0-4 4-6 8-6s8 2 8 6',
  cloud: 'M7 18a4 4 0 0 1 0-8 6 6 0 0 1 11 2 3 3 0 0 1-1 6z',
}

const Icon = ({ name }: { name?: string }) => {
  const path = name ? ICONS[name] : undefined
  if (!path) {
    return <span className="ds-flow-dot" aria-hidden />
  }
  return (
    <svg className="ds-flow-icon" viewBox="0 0 24 24" aria-hidden focusable="false">
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

const Step = ({ step }: { step: FlowStep }) => (
  <>
    <div className={`ds-flow-step${step.accent ? ` ds-flow-${step.accent}` : ''}`}>
      <Icon name={step.icon} />
      <div className="ds-flow-text">
        <p className={step.pill ? 'ds-flow-pill' : 'ds-flow-title'}>{step.title}</p>
        {step.detail ? <p className="ds-flow-detail">{step.detail}</p> : null}
      </div>
      {step.children.length > 0 ? (
        <div className="ds-flow-children">
          {step.children.map((child) => (
            <Step key={child.title} step={child} />
          ))}
        </div>
      ) : null}
    </div>
    <span className="ds-flow-arrow" aria-hidden>
      ↓
    </span>
  </>
)

export const FlowCard = memo(function FlowCard({ value }: { value: string }) {
  const flow = useMemo(() => readFlow(value), [value])
  if (!flow) {
    return <pre className="ds-card-fallback">{value}</pre>
  }
  return (
    <section className="ds-flow">
      {flow.title ? <h3 className="ds-flow-heading">{flow.title}</h3> : null}
      {flow.steps.map((step) => (
        <Step key={step.title} step={step} />
      ))}
      {flow.note ? <p className="ds-flow-note">{flow.note}</p> : null}
    </section>
  )
})
