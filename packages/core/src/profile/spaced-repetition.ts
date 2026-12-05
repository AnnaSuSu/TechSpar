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
type Review = { event: 'reviewed'; sm2: true; session_id: string; date: string; score: number; evidence?: string; negative_evidence?: boolean }

// Across either matching questions or archive copies of one session, keep the
// lowest failing score if present, otherwise the highest score.
export function decisiveScore<T extends { score: number; evidence?: string }>(current: T | undefined, next: T): T {
  if (!current) return next
  if (current.score === next.score) return (current.evidence ?? '') <= (next.evidence ?? '') ? current : next
  if (current.score < 5 || next.score < 5) return next.score < current.score ? next : current
  return next.score > current.score ? next : current
}

function tracked(entry: State): entry is Review {
  return entry?.event === 'reviewed' && entry.sm2 === true && typeof entry.session_id === 'string'
    && typeof entry.score === 'number' && Number.isFinite(entry.score)
    && typeof entry.date === 'string' && Number.isFinite(Date.parse(entry.date))
}

function compare(a: Review, b: Review): number {
  return Date.parse(a.date) - Date.parse(b.date) || Number(a.score < 5) - Number(b.score < 5)
    || (a.session_id < b.session_id ? -1 : a.session_id > b.session_id ? 1 : 0)
}

function combine(a: Review, b: Review): Review {
  return {
    ...decisiveScore(a, b),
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
  let state = start
  const ordered = [...reviews.values()].sort(compare)
  for (const review of ordered) {
    if (Date.parse(review.date) >= cutoff) state = sm2Update(state, review.score, new Date(review.date))
  }
  point.sr_baseline = start
  point.sr = state
  if (sources.length > 1) {
    // Keep other events in their original positions. One canonical review per
    // session also prevents subsequent archive imports from growing the history.
    point.history = point.history.flatMap(entry => {
      if (!tracked(entry)) return [entry]
      const review = reviews.get(entry.session_id)
      reviews.delete(entry.session_id)
      return review ? [review] : []
    })
  }
}
