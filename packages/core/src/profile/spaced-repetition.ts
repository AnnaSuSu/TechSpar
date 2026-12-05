import type { CandidateProfile } from './model.ts'

export function sm2Update(state: Record<string, unknown>, score: number, today = new Date()): Record<string, unknown> {
  const quality = score <= 2 ? 0 : score <= 4 ? 2 : score <= 5 ? 3 : score <= 7 ? 4 : 5
  let ease = Number(state.ease_factor || 2.5)
  let repetitions = Number(state.repetitions || 0)
  let interval: number
  if (quality >= 3) { interval = repetitions === 0 ? 1 : repetitions === 1 ? 3 : Math.trunc(Number(state.interval_days || 1) * ease); repetitions += 1 }
  else { interval = 1; repetitions = 0 }
  ease = Math.max(1.3, ease + (0.1 - (5 - quality) * (0.08 + (5 - quality) * 0.02)))
  const next = new Date(today.getTime()); next.setUTCDate(next.getUTCDate() + interval)
  return { interval_days: interval, ease_factor: Math.round(ease * 100) / 100, repetitions, next_review: next.toISOString().slice(0, 10), last_score: score }
}

type State = Record<string, unknown>
type Review = { event: 'reviewed'; sm2: true; session_id: string; date: string; score: number; evidence?: string; negative_evidence?: boolean; sm2_legacy?: boolean }

// Across either matching questions or archive copies of one session, keep the
// lowest failing score if present, otherwise the highest score.
export function decisiveScore<T extends { score: number; evidence?: string }>(current: T | undefined, next: T): T {
  if (!current) return next
  if (current.score === next.score) return (current.evidence ?? '') <= (next.evidence ?? '') ? current : next
  if (current.score < 5 || next.score < 5) return next.score < current.score ? next : current
  return next.score > current.score ? next : current
}

function tracked(entry: State): entry is Review {
  return entry?.event === 'reviewed' && !entry.prediction_only && entry.sm2 === true && typeof entry.session_id === 'string'
    && typeof entry.score === 'number' && Number.isFinite(entry.score)
    && typeof entry.date === 'string' && Number.isFinite(Date.parse(entry.date))
}

function compare(a: Review, b: Review): number {
  return Date.parse(a.date) - Date.parse(b.date) || Number(a.score < 5) - Number(b.score < 5)
    || (a.session_id < b.session_id ? -1 : a.session_id > b.session_id ? 1 : 0)
}

function combine(a: Review, b: Review): Review {
  // An anonymous legacy review could use an overall fallback score. Once the
  // question has an attributable score, prefer it over that fallback.
  let chosen = decisiveScore(a, b)
  if (a.score >= 5 && b.score >= 5 && Boolean(a.sm2_legacy) !== Boolean(b.sm2_legacy)) chosen = a.sm2_legacy ? b : a
  return {
    ...chosen,
    date: new Date(Math.min(Date.parse(a.date), Date.parse(b.date))).toISOString(),
    ...(a.negative_evidence || b.negative_evidence ? { negative_evidence: true } : {}),
  }
}

function baseline(point: State): State {
  const state = point.sr_baseline ?? point.sr
  return state && typeof state === 'object' && !Array.isArray(state) ? state as State : {}
}

function baselineDay(state: State): number {
  if (typeof state.next_review !== 'string' || typeof state.interval_days !== 'number') return -Infinity
  const at = Date.parse(state.next_review) - state.interval_days * 86400000
  return Number.isFinite(at) ? at : -Infinity
}

// Legacy schedules may include observations absent from history. Keep the most
// recent such snapshot when two devices first adopted tracked reviews separately.
function compareBaselines(a: State, b: State): number {
  const key = (s: State) => JSON.stringify([s.repetitions, s.interval_days, s.ease_factor, s.last_score, s.next_review])
  return baselineDay(a) - baselineDay(b) || Number(a.repetitions ?? 0) - Number(b.repetitions ?? 0)
    || Object.keys(a).length - Object.keys(b).length || key(a).localeCompare(key(b))
}

// The old writer used the UTC day of the profile update in score_history. An
// anonymous review can be linked only if its source identifies a single session.
export function legacySessionByDay(profile: CandidateProfile): (date: string) => string | undefined {
  const dates = new Map<string, string | undefined>()
  const ids = new Set(Object.keys(profile.session_extractions ?? {}))
  const recorded = new Set<string>()
  for (const row of profile.stats?.score_history ?? []) {
    if (typeof row?.session_id !== 'string' || typeof row.date !== 'string') continue
    ids.add(row.session_id)
    recorded.add(row.session_id)
    const day = row.date.slice(0, 10)
    if (!dates.has(day)) dates.set(day, row.session_id)
    else if (dates.get(day) !== row.session_id) dates.set(day, undefined)
  }
  const only = profile.stats?.total_sessions === 1 && ids.size === 1 ? [...ids][0] : undefined
  const complete = profile.stats?.total_sessions === recorded.size && ids.size === recorded.size
  return date => complete ? dates.get(date.slice(0, 10)) ?? only : only
}

export function attributeLegacyReviews(point: State, sessionByDay: (date: string) => string | undefined): State {
  if (point.source === 'predicted' || point.source === 'consolidated' || point.axis === 'performance' || !Array.isArray(point.history)
    || !point.history.some(entry => entry?.event === 'reviewed' && !entry.prediction_only && entry.sm2 !== true)) return point
  // The old writer reused one timestamp for the review and its transitions.
  // A day alone cannot tie an independent improvement to a specific review.
  const reviewsAt = new Map<string, string | undefined>()
  for (const entry of point.history) {
    if (entry?.event !== 'reviewed' || entry.prediction_only || entry.sm2 === true || typeof entry.date !== 'string' || !entry.date.includes('T')) continue
    const owner = sessionByDay(entry.date)
    const id = !entry.session_id || entry.session_id === owner ? owner : undefined
    if (!reviewsAt.has(entry.date)) reviewsAt.set(entry.date, id)
    else if (reviewsAt.get(entry.date) !== id) reviewsAt.set(entry.date, undefined)
  }
  const history = point.history.map(entry => {
    if (!entry || entry.prediction_only || entry.session_id || typeof entry.date !== 'string') return entry
    if (entry.event === 'improved') {
      const id = reviewsAt.get(entry.date)
      return id ? { ...entry, session_id: id } : entry
    }
    if (entry.event !== 'reviewed') return entry
    const id = sessionByDay(entry.date)
    return id ? { ...entry, session_id: id, sm2_legacy: true } : entry
  })
  return { ...point, history }
}

export function legacyReviewSnapshot(point: State, peer: State, sessionByDay: (date: string) => string | undefined): State {
  if (!Array.isArray(point.history)) return point
  let history = point.history
  // A previous import could retain the transition while replacing its review's
  // original timestamp. Recover its ID only from the same identifiable event
  // in the other archive and an actual scored session in this source.
  if (Array.isArray(peer.history) && history.some(entry => entry?.event === 'improved' && !entry.session_id)) {
    const scored = new Set(history.filter(tracked).map(entry => entry.session_id))
    const claims = new Map<string, string | undefined>()
    const key = (entry: State) => JSON.stringify([entry.date, entry.evidence])
    for (const entry of peer.history) {
      if (entry?.event !== 'improved' || entry.prediction_only || typeof entry.session_id !== 'string' || typeof entry.evidence !== 'string' || !entry.evidence) continue
      const match = key(entry)
      if (!claims.has(match)) claims.set(match, entry.session_id)
      else if (claims.get(match) !== entry.session_id) claims.set(match, undefined)
    }
    history = history.map(entry => {
      if (entry?.event !== 'improved' || entry.prediction_only || entry.session_id || typeof entry.date !== 'string' || !entry.date.includes('T')) return entry
      const id = claims.get(key(entry))
      return id && scored.has(id) && sessionByDay(entry.date) === id ? { ...entry, session_id: id } : entry
    })
  }
  const scores = history.filter(entry => entry?.event === 'reviewed' && !entry.prediction_only && entry.sm2 !== true).map(entry => ({ ...entry, sm2: true }))
  if (!scores.length || !scores.every(tracked) || new Set(scores.map(entry => entry.session_id)).size !== scores.length) return { ...point, history }
  const rebuilt = scores.sort(compare).reduce((state, entry) => sm2Update(state, entry.score, new Date(entry.date)), {} as State)
  if (Object.keys(rebuilt).some(key => rebuilt[key] !== baseline(point)[key])) return { ...point, history }
  // Only promote old observations when they reproduce the entire saved schedule.
  // Unknown earlier practice remains inside its opaque baseline otherwise.
  return { ...point, sr_baseline: {}, history: history.map(entry => entry?.event === 'reviewed' && !entry.prediction_only ? { ...entry, sm2: true } : entry) }
}

export function replayReviewSchedule(point: State, sources: State[] = [point]): void {
  if (!Array.isArray(point.history)) return
  const reviews = new Map<string, Review>()
  for (const entry of point.history) {
    if (!tracked(entry)) continue
    const previous = reviews.get(entry.session_id)
    reviews.set(entry.session_id, previous ? combine(previous, entry) : entry)
  }
  if (!reviews.size) return
  const start = sources.map(baseline).sort(compareBaselines).at(-1)!
  const cutoff = baselineDay(start)
  const covered = new Map<string, boolean>()
  for (const source of sources) {
    if (!Object.keys(start).length || compareBaselines(baseline(source), start) !== 0 || !Array.isArray(source.history)) continue
    for (const entry of source.history) {
      if (entry?.event === 'reviewed' && !entry.prediction_only && (entry.sm2 !== true || entry.sm2_in_baseline === true) && typeof entry.session_id === 'string' && typeof entry.score === 'number') {
        covered.set(entry.session_id, covered.get(entry.session_id) === true || entry.negative_evidence === true || entry.score < 5)
      }
    }
  }
  let state = start
  const ordered = [...reviews.values()].sort(compare)
  for (const review of ordered) {
    if (!covered.has(review.session_id) && Date.parse(review.date) >= cutoff) state = sm2Update(state, review.score, new Date(review.date))
  }
  point.sr_baseline = start
  point.sr = state
  if (sources.length > 1) {
    // Keep other events in their original positions. One canonical review per
    // session also prevents subsequent archive imports from growing the history.
    const emitted = new Set<string>()
    point.history = point.history.flatMap(entry => {
      if (!tracked(entry)) {
        if (entry?.event === 'reviewed' && !entry.prediction_only && covered.has(entry.session_id) && reviews.get(entry.session_id)?.score === entry.score) return []
        return [entry]
      }
      const review = reviews.get(entry.session_id)
      if (!review || emitted.has(review.session_id)) return []
      emitted.add(review.session_id)
      if (!covered.has(review.session_id)) return [review]
      // Keep the actual scored evidence for improvement decisions while the
      // opaque legacy baseline continues to own its SM-2 update.
      return [{ ...review, sm2_in_baseline: true, ...(covered.get(review.session_id) && { negative_evidence: true }) }]
    })
  }
}
