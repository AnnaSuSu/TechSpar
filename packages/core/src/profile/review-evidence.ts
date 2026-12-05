import type { InterviewSession } from '../interview/model.ts'
import type { CandidateProfile } from './model.ts'
import { isObservedWeakPoint } from './predicted-weak-points.ts'

export function linkedScoreSessions(...profiles: CandidateProfile[]): Set<string> {
  const sessions = new Set<string>()
  for (const profile of profiles) {
    if (Array.isArray(profile._linked_score_sessions)) {
      for (const id of profile._linked_score_sessions) if (typeof id === 'string' && id) sessions.add(id)
    }
    // Older writers with native session IDs flagged every extracted weakness as
    // negative, including fallback scores. An inferred legacy ID proves no link.
    if (!Array.isArray(profile.weak_points)) continue
    for (const point of profile.weak_points) {
      if (!point || !isObservedWeakPoint(point) || !Array.isArray(point.history)) continue
      for (const entry of point.history) {
        if (entry?.event === 'reviewed' && !entry.prediction_only && entry.sm2_legacy !== true &&
            entry.negative_evidence !== true && typeof entry.score === 'number' && entry.score >= 5 &&
            typeof entry.session_id === 'string' && entry.session_id) sessions.add(entry.session_id)
      }
    }
  }
  return sessions
}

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
  if (entry?.prediction_only) return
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

type HistoryEntry = Record<string, unknown>
type PraiseLinks = Map<string, Set<string>>

function praiseLinks(entries: HistoryEntry[]): PraiseLinks {
  const links: PraiseLinks = new Map()
  for (const entry of entries) {
    if (entry?.prediction_only || (entry?.event !== 'positive_evidence' && entry?.event !== 'praise_support') ||
        typeof entry.session_id !== 'string' || !Array.isArray(entry.supported_by)) continue
    const prior = links.get(entry.session_id) ?? new Set<string>()
    for (const id of entry.supported_by) if (typeof id === 'string' && id !== entry.session_id) prior.add(id)
    links.set(entry.session_id, prior)
  }
  return links
}

function visitPriorPraise(links: PraiseLinks, start: string, seen: Set<string>, visit?: (id: string) => boolean): void {
  const pending = [start]
  while (pending.length) {
    const id = pending.pop()!
    if (seen.has(id)) continue
    seen.add(id)
    if (visit?.(id)) return
    for (const prior of links.get(id) ?? []) pending.push(prior)
  }
}

// Link a fresh observation to the sessions it saw. A continuous series needs
// just one immediate predecessor per session; separate imports can have several.
function priorPraiseHeads(praise: Signal[], freshId: string, links: PraiseLinks): string[] {
  const candidates = praise.map(signal => signal.id!).filter(id => id !== freshId)
  const referenced = new Set<string>()
  for (const id of candidates) for (const prior of links.get(id) ?? []) referenced.add(prior)
  const heads: string[] = []
  const seen = new Set([freshId])
  for (const id of [...candidates.filter(id => !referenced.has(id)), ...candidates]) {
    if (seen.has(id)) continue
    heads.push(id)
    visitPriorPraise(links, id, seen)
  }
  return heads
}

function qualifiedPraise(praise: Signal[], links: PraiseLinks): Signal | undefined {
  const rank = new Map(praise.map((signal, index) => [signal.id!, index]))
  let earliest = praise.length
  for (let i = 0; i < earliest; i++) {
    const start = praise[i]!.id!
    visitPriorPraise(links, start, new Set(), id => {
      const peer = rank.get(id)
      if (id !== start && peer !== undefined) earliest = Math.min(earliest, Math.max(i, peer))
      return earliest === i
    })
  }
  return praise[earliest]
}

export function preserveLegacyImprovement(snapshot: Record<string, unknown>, entries: Record<string, unknown>[]): void {
  const at = legacyImprovementAt(snapshot)
  if (at !== undefined && !entries.some(entry => entry?.event === 'improved' && !entry.session_id && timestamp(entry.date) === at)) {
    entries.push({ event: 'improved', date: new Date(at).toISOString() })
  }
  // Older transitions have no support links. Bind them within the original
  // snapshot before importing other sessions that the triggering review never saw.
  if (!Array.isArray(snapshot.history)) return
  const history: HistoryEntry[] = snapshot.history
  const known = praiseLinks(history)
  for (const entry of history) {
    const id = entry?.session_id
    if (entry?.event !== 'improved' || entry.prediction_only || typeof id !== 'string' || known.has(id)) continue
    const time = timestamp(entry.date)
    const before = history.map(signalFrom).filter((signal): signal is Signal => signal !== undefined && signal.at <= time)
    const reset = before.reduce((last, signal) => signal.kind === 'negative' ? Math.max(last, signal.at) : last, -Infinity)
    const praise = before.filter(signal => signal.kind === 'praise' && signal.at > reset)
    if (!praise.some(signal => signal.id === id)) continue
    const support = priorPraiseHeads(praise, id, known).sort()
    if (!entries.some(row => row?.event === 'praise_support' && row.session_id === id && Array.isArray(row.supported_by) &&
      row.supported_by.length === support.length && row.supported_by.every((peer: unknown, index: number) => peer === support[index]))) {
      entries.push({ event: 'praise_support', session_id: id, date: entry.date, supported_by: support })
    }
    known.set(id, new Set(support))
  }
}

type ReviewContext = { linkedScoreSessions?: ReadonlySet<string>; freshPraiseId?: string; onlyScoredPraiseConflicts?: boolean }

// Raw reviews take precedence over their derived transition in the same session.
// Old profiles can have only a transition or a dated improvement snapshot.
export function reviewDecision(point: Record<string, unknown>, { linkedScoreSessions, freshPraiseId, onlyScoredPraiseConflicts }: ReviewContext): Signal | undefined {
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
    if (signal.kind === 'praise' && linkedScoreSessions?.has(signal.id)) signal.kind = 'neutral'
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
  const links = praiseLinks(point.history)
  if (freshPraiseId && !links.has(freshPraiseId)) {
    const row = point.history.find(entry => entry?.event === 'positive_evidence' && !entry.prediction_only && entry.session_id === freshPraiseId)
    if (row) {
      const support = praise.some(signal => signal.id === freshPraiseId) ? priorPraiseHeads(praise, freshPraiseId, links) : []
      row.supported_by = support
      links.set(freshPraiseId, new Set(support))
    }
  }
  const threshold = qualifiedPraise(praise, links)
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

export function correctUnsupportedPraise(point: Record<string, unknown>, linkedScoreSessions?: ReadonlySet<string>): void {
  if (!point.improved) return
  const context = { linkedScoreSessions, onlyScoredPraiseConflicts: true }
  let decision = reviewDecision(point, context)
  if (decision?.kind !== 'neutral' && decision?.kind !== 'negative') return
  // A single imported older archive may still contain an independently earned
  // improvement. Recover its witnesses just as the two-archive path does.
  const entries = point.history as HistoryEntry[]
  const previousLength = entries.length
  preserveLegacyImprovement(point, entries)
  if (entries.length !== previousLength) decision = reviewDecision(point, context)
  if (decision?.kind !== 'neutral' && decision?.kind !== 'negative') return
  const legacyAt = legacyImprovementAt(point)
  if (legacyAt === undefined || legacyAt <= decision.at) point.improved = false
}

export function mergeReviewImprovement(merged: Record<string, unknown>, local: Record<string, unknown>, archive: Record<string, unknown>, linkedScoreSessions?: ReadonlySet<string>): void {
  const entries = merged.history
  if (!Array.isArray(entries) || !entries.some(entry => signalFrom(entry)?.id)) return
  preserveLegacyImprovement(local, entries)
  preserveLegacyImprovement(archive, entries)
  const decision = reviewDecision(merged, { linkedScoreSessions })
  if (!decision) return
  merged.improved = decision.kind !== 'negative' && decision.kind !== 'neutral'
  if (merged.improved) merged.improved_at = new Date(decision.at).toISOString()
}
