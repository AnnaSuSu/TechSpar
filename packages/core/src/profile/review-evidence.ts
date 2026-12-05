import type { InterviewSession } from '../interview/model.ts'

function timestamp(value: unknown): number {
  if (typeof value !== 'string') return NaN
  // SQLite CURRENT_TIMESTAMP uses UTC, without an offset or a T separator.
  const sqlite = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?$/.test(value)
  return Date.parse(sqlite ? value.replace(' ', 'T') + 'Z' : value)
}

export function reviewEvidenceDate(session: InterviewSession, fallback: string): string {
  // Recording reviews reconstruct their transcript in the background. Their
  // creation time records submission of the original recording instead.
  if (session.mode !== 'recording' && session.mode !== 'copilot') {
    for (let i = session.transcript.length - 1; i >= 0; i--) {
      const message = session.transcript[i]!
      const at = timestamp(message.time)
      if (message.role === 'user' && Number.isFinite(at)) return new Date(at).toISOString()
    }
  }
  const created = timestamp(session.created_at)
  return Number.isFinite(created) ? new Date(created).toISOString() : fallback
}

type Signal = { kind: 'negative' | 'score' | 'neutral' | 'praise' | 'improved'; at: number; id?: string; evidence?: string }
const priority = { negative: 4, score: 3, neutral: 2, praise: 1, improved: 0 }

function signalFrom(entry: Record<string, unknown>): Signal | undefined {
  const at = timestamp(entry?.date)
  if (!Number.isFinite(at)) return
  const id = typeof entry.session_id === 'string' && entry.session_id ? entry.session_id : undefined
  const score = typeof entry.score === 'number' ? entry.score : undefined
  let kind: Signal['kind']
  if (entry.event === 'regressed' || (entry.event === 'reviewed' && (entry.negative_evidence === true || (score !== undefined && score < 5)))) kind = 'negative'
  else if (entry.event === 'reviewed' && entry.sm2_legacy !== true && id && score !== undefined && score >= 5) kind = score >= 8 ? 'score' : 'neutral'
  else if (entry.event === 'positive_evidence' && id) kind = 'praise'
  else if (entry.event === 'improved') kind = 'improved'
  else return
  return { kind, at, id, evidence: typeof entry.evidence === 'string' ? entry.evidence : undefined }
}

function legacyImprovementAt(snapshot: Record<string, unknown>): number | undefined {
  const at = timestamp(snapshot.improved_at)
  if (!snapshot.improved || !Number.isFinite(at)) return
  // A modern improvement can move to an earlier copy of the same session on
  // import. Its recalculated date must never become independent evidence.
  const documented = Array.isArray(snapshot.history) && snapshot.history.some(entry => {
    const signal = signalFrom(entry)
    return signal?.at === at && signal.kind !== 'negative' && signal.kind !== 'neutral'
  })
  if (!documented) return at
}

export function preserveLegacyImprovement(snapshot: Record<string, unknown>, entries: Record<string, unknown>[]): void {
  const at = legacyImprovementAt(snapshot)
  if (at !== undefined && !entries.some(entry => entry?.event === 'improved' && !entry.session_id && timestamp(entry.date) === at)) {
    entries.push({ event: 'improved', date: new Date(at).toISOString() })
  }
}

// Raw reviews take precedence over their derived transition in the same session.
// Old profiles can have only a transition or a dated improvement snapshot.
export function reviewDecision(point: Record<string, unknown>, freshPraiseId?: string, onlyScoredPraiseConflicts = false): Signal | undefined {
  if (!Array.isArray(point.history)) return
  const sessions = new Map<string, Signal>()
  const signals: Signal[] = []
  const improvementSessions = new Set<string>()
  const praiseSessions = new Set<string>()
  for (const entry of point.history) {
    const signal = signalFrom(entry)
    if (!signal) continue
    if (signal.kind === 'improved' && signal.id) improvementSessions.add(signal.id)
    if (signal.kind === 'praise' && signal.id) praiseSessions.add(signal.id)
    if (!signal.id) { signals.push(signal); continue }
    const previous = sessions.get(signal.id)
    if (!previous || priority[signal.kind] > priority[previous.kind] ||
        (signal.kind === previous.kind && signal.at < previous.at)) sessions.set(signal.id, signal)
  }
  let conflict: Signal | undefined
  for (const [id, signal] of sessions) {
    signals.push(signal)
    if (signal.kind === 'neutral' && (praiseSessions.has(id) || improvementSessions.has(id))) {
      if (!conflict || signal.at > conflict.at) conflict = signal
    }
  }
  if (onlyScoredPraiseConflicts && !conflict) return
  // Equal-time negative evidence resets every positive at that instant. The ID
  // orders equally dated positive sessions independently of archive direction.
  signals.sort((a, b) => a.at - b.at || Number(a.kind === 'negative') - Number(b.kind === 'negative') || (a.id ?? '').localeCompare(b.id ?? ''))
  const reset = signals.map(signal => signal.kind).lastIndexOf('negative')
  const afterReset = signals.slice(reset + 1)
  const praise = afterReset.filter(signal => signal.kind === 'praise')
  const recorded = praise.find((signal, index) => index >= 1 && improvementSessions.has(signal.id!))
  const fresh = praise.findIndex(signal => signal.id === freshPraiseId)
  let threshold = recorded
  if (!threshold && point.improved) threshold = praise[1]
  if (!threshold && fresh >= 0) threshold = praise[Math.max(1, fresh)]
  const decision = afterReset.find(signal => signal.kind === 'score' || signal.kind === 'improved' || signal === threshold)
  if (decision || !point.improved) return decision ?? signals[reset]
  // A scored copy can invalidate one of the two sessions behind a stored improvement.
  // A neutral score never resets praise from another session or an independent legacy improvement.
  if (conflict && (reset < 0 || conflict.at > signals[reset]!.at)) {
    const documentedImprovement = improvementSessions.size > 0 || Number.isFinite(timestamp(point.improved_at))
    if (documentedImprovement && legacyImprovementAt(point) === undefined) return conflict
  }
  return signals[reset]
}

export function correctUnsupportedPraise(point: Record<string, unknown>): void {
  if (!point.improved) return
  const decision = reviewDecision(point, undefined, true)
  if (decision?.kind !== 'neutral' && decision?.kind !== 'negative') return
  const legacyAt = legacyImprovementAt(point)
  if (legacyAt === undefined || legacyAt <= decision.at) point.improved = false
}

export function mergeReviewImprovement(merged: Record<string, unknown>, local: Record<string, unknown>, archive: Record<string, unknown>): void {
  const entries = merged.history
  if (!Array.isArray(entries) || !entries.some(entry => signalFrom(entry)?.id)) return
  preserveLegacyImprovement(local, entries)
  preserveLegacyImprovement(archive, entries)
  const decision = reviewDecision(merged)
  if (!decision) return
  merged.improved = decision.kind !== 'negative' && decision.kind !== 'neutral'
  if (merged.improved) merged.improved_at = new Date(decision.at).toISOString()
}
