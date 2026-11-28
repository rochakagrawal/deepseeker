import { useSettings } from './settings.js'

/**
 * Auto-diagnostics: what the 15-minute job found and fixed.
 *
 * The job runs on the owner's machine; the Worker only stores its reports, so
 * this reads from /v1/diagnostics. The endpoint is owner-only, which is why the
 * panel is empty for a PIN profile rather than lying.
 */

export type DiagSeverity = 'high' | 'medium' | 'low'

export type DiagFinding = {
  severity: DiagSeverity
  kind: string
  turn: string
  question?: string
  title: string
  detail?: string
}

export type DiagRun = {
  id: string
  startedAt: number
  finishedAt: number
  status: 'running' | 'ok' | 'issues' | 'fixed' | 'error'
  windowMs: number
  turns: number
  findings: DiagFinding[]
  fixes: string[]
  summary: string
}

export const fetchDiagnostics = async (limit = 5): Promise<DiagRun[]> => {
  const apiKey = useSettings.getState().apiKey
  const response = await fetch(`/v1/diagnostics?limit=${limit}`, {
    headers: { authorization: `Bearer ${apiKey}` },
    cache: 'no-store',
  })
  if (!response.ok) {
    throw new Error(`Diagnostics unavailable (${response.status})`)
  }
  const body: unknown = await response.json().catch(() => null)
  const runs = (body as { runs?: unknown } | null)?.runs
  if (!Array.isArray(runs)) return []
  return runs.filter(
    (run): run is DiagRun =>
      Boolean(run) &&
      typeof run === 'object' &&
      typeof (run as DiagRun).id === 'string' &&
      Array.isArray((run as DiagRun).findings) &&
      Array.isArray((run as DiagRun).fixes)
  )
}
