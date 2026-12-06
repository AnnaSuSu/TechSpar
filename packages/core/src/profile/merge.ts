import type { CandidateProfile } from './model.ts'
import { isObservedWeakPoint, normalizePredictionText, PREDICTION_CONFIRMED, PREDICTION_DISPROVED, PREDICTION_EXPIRED, predictionHistory, predictionKey, predictionLastSeen } from './predicted-weak-points.ts'
import { pendingReconcileSessions } from './reconcile.ts'
import { correctUnsupportedPraise, linkedScoreSessions, mergeReviewImprovement } from './review-evidence.ts'
import { attributeLegacyReviews, legacyReviewSnapshot, legacySessionByDay, replayReviewSchedule } from './spaced-repetition.ts'

function clone<T>(value: T): T { return structuredClone(value) }
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
  return JSON.stringify(value)
}
function mergeList(local: unknown[], archive: unknown[]): unknown[] {
  const output = clone(local); const seen = new Set(output.map(canonical))
  for (const item of archive) { const key = canonical(item); if (!seen.has(key)) { output.push(clone(item)); seen.add(key) } }
  return output
}
function mergeGeneric(local: unknown, archive: unknown): unknown {
  if (local === undefined || local === null || local === '') return clone(archive)
  if (Array.isArray(local) && Array.isArray(archive)) return mergeList(local, archive)
  if (local && archive && typeof local === 'object' && typeof archive === 'object' && !Array.isArray(local) && !Array.isArray(archive)) {
    const output = clone(local) as Record<string, unknown>
    for (const [key, value] of Object.entries(archive as Record<string, unknown>)) output[key] = key in output ? mergeGeneric(output[key], value) : clone(value)
    return output
  }
  return clone(local)
}
function normalized(value: unknown): string { return String(value || '').toLocaleLowerCase().replace(/\s+/g, ' ').trim() }
function recency(value: Record<string, unknown>): string { return ['last_seen', 'improved_at', 'archived_at', 'last_assessed', 'retrospective_at', 'updated_at'].map((key) => typeof value[key] === 'string' ? value[key] as string : '').sort().at(-1) || '' }
function archiveStateTime(fact: Record<string, unknown>): number {
  const event = fact.archived ? 'archived' : 'unarchived'
  let latest = fact.archived && typeof fact.archived_at === 'string' ? Date.parse(fact.archived_at) : NaN
  for (const entry of Array.isArray(fact.history) ? fact.history : []) {
    if (entry?.event !== event || typeof entry.date !== 'string') continue
    const at = Date.parse(entry.date)
    if (Number.isFinite(at) && (!Number.isFinite(latest) || at > latest)) latest = at
  }
  return Number.isFinite(latest) ? latest : Date.parse(recency(fact)) || 0
}
function mergeFact(local: Record<string, unknown>, archive: Record<string, unknown>): Record<string, unknown> {
  const output = mergeGeneric(local, archive) as Record<string, unknown>
  output.first_seen = [local.first_seen, archive.first_seen].filter((value): value is string => typeof value === 'string' && Boolean(value)).sort()[0] || local.first_seen || archive.first_seen
  output.last_seen = [local.last_seen, archive.last_seen].filter((value): value is string => typeof value === 'string' && Boolean(value)).sort().at(-1) || local.last_seen || archive.last_seen
  output.times_seen = Math.max(Number(local.times_seen || 1), Number(archive.times_seen || 1))
  const newer = recency(archive) > recency(local) ? archive : local
  for (const key of ['improved', 'improved_at', 'sr']) if (key in newer) output[key] = clone(newer[key])
  if (typeof output.archived === 'boolean') {
    let state = local
    if (typeof local.archived !== 'boolean' || (typeof archive.archived === 'boolean' && archiveStateTime(archive) > archiveStateTime(local))) state = archive
    output.archived = state.archived
    for (const key of ['archived_at', 'archived_reason']) {
      if (state.archived && key in state) output[key] = clone(state[key])
      else delete output[key]
    }
  }
  for (const key of ['history', 'examples', 'consolidates']) if (Array.isArray(local[key]) && Array.isArray(archive[key])) { const list = mergeList(local[key] as unknown[], archive[key] as unknown[]); output[key] = key === 'examples' ? list.slice(-5) : list }
  return output
}
type ReviewSources = {
  localSession: ReturnType<typeof legacySessionByDay>
  archiveSession: ReturnType<typeof legacySessionByDay>
  scoredSessions: ReadonlySet<string>
}

function mergePredictionArchiveState(merged: Record<string, unknown>, local: Record<string, unknown>, archive: Record<string, unknown>): void {
  const pair = [local, archive]
  // ISO strings with different offsets do not sort in chronological order.
  const snapshots = pair.map(point => ({ point, seen: predictionLastSeen(point) }))
  const latest = snapshots.flatMap(({ seen }) => seen ? [seen] : [])
    .sort((a, b) => b.time - a.time || a.date.localeCompare(b.date))[0]
  if (latest) merged.last_seen = latest.date

  const disproved = pair.filter(point => point.archived && point.archived_reason === PREDICTION_DISPROVED)
    .sort((a, b) => archiveStateTime(b) - archiveStateTime(a))[0]
  if (disproved) {
    Object.assign(merged, { archived: true, archived_at: disproved.archived_at, archived_reason: PREDICTION_DISPROVED })
  } else if (merged.archived_reason === PREDICTION_EXPIRED) {
    const expired = snapshots.find(({ point }) => point.archived && point.archived_reason === PREDICTION_EXPIRED)?.seen
    if (expired && snapshots.some(({ point, seen }) => !point.archived && seen && seen.time > expired.time)) {
      merged.archived = false
      delete merged.archived_at
      delete merged.archived_reason
    }
  }
}

export function coalescePredictions<T extends Record<string, unknown>>(points: T[]): T[] {
  const unique: T[] = []
  const positions = new Map<string, number>()
  for (const point of points) {
    if (point.source === 'predicted' && typeof point.point === 'string') {
      const key = predictionKey(point.topic, point.point)
      const position = positions.get(key)
      if (position !== undefined) {
        const previous = unique[position]!
        const merged = mergeFact(previous, point) as T
        mergePredictionArchiveState(merged, previous, point)
        unique[position] = merged
        continue
      }
      positions.set(key, unique.length)
    }
    unique.push(point)
  }
  return unique
}

function combineObservedAndPredicted(points: Record<string, unknown>[]): Record<string, unknown>[] {
  type Owners = Map<string, Record<string, unknown> | null>
  const owners: Owners = new Map()
  const activeNames: Owners = new Map()
  function addOwner(index: Owners, key: string, point: Record<string, unknown>): void {
    if (!index.has(key)) index.set(key, point)
    else if (index.get(key) !== point) index.set(key, null)
  }
  for (const point of points) {
    if (!isObservedWeakPoint(point) || typeof point.point !== 'string') continue
    let hasConfirmedRole = false
    for (const entry of Array.isArray(point.history) ? point.history : []) {
      if (entry?.event !== PREDICTION_CONFIRMED || typeof entry.prediction !== 'string') continue
      addOwner(owners, predictionKey(entry.role, entry.prediction), point)
      if (typeof entry.role === 'string' && entry.role.trim()) hasConfirmedRole = true
    }
    // A confirmed observation belongs to the recorded job predictions. Only
    // observations without that history need the legacy topic and text match.
    const name = normalizePredictionText(point.point)
    if (hasConfirmedRole) {
      // Another observation with this name cannot make the job-independent
      // fallback unambiguous merely because the confirmed record was skipped.
      if (!point.archived) activeNames.set(name, null)
      continue
    }
    addOwner(owners, predictionKey(point.topic, point.point), point)
    if (!point.archived) addOwner(activeNames, name, point)
  }
  return points.filter(point => {
    if (point.source !== 'predicted' || typeof point.point !== 'string') return true
    const key = predictionKey(point.topic, point.point)
    const observed = owners.has(key) ? owners.get(key) : !point.archived && activeNames.get(normalizePredictionText(point.point))
    if (!observed) return true
    const history = predictionHistory(point.history)
    if (history.length) observed.history = mergeList(Array.isArray(observed.history) ? observed.history : [], history)
    return false
  })
}

function mergeFacts(local: unknown, archive: unknown, reviews?: ReviewSources): Array<Record<string, unknown>> {
  const output = (Array.isArray(local) ? local : []).filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
    .map(item => clone(reviews ? attributeLegacyReviews(item, reviews.localSession) : item))
  const key = (item: Record<string, unknown>) => `${normalized(item.topic)}\0${normalized(item.point)}${reviews && item.source === 'consolidated' ? '\0consolidated' : ''}`
  const index = new Map<string, number>()
  output.forEach((item, position) => {
    if (!reviews || item.source !== 'predicted') index.set(key(item), position)
  })
  for (const item of (Array.isArray(archive) ? archive : [])) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const source = reviews ? attributeLegacyReviews(item, reviews.archiveSession) : item as Record<string, unknown>
    if (reviews && source.source === 'predicted') {
      output.push(clone(source))
      continue
    }
    const marker = key(source); const position = index.get(marker)
    if (position === undefined) { index.set(marker, output.length); output.push(clone(source)); continue }
    let previous = output[position]!
    let incoming = source
    if (reviews && isObservedWeakPoint(previous) && isObservedWeakPoint(incoming) && (previous.sr_baseline != null || incoming.sr_baseline != null)) {
      previous = legacyReviewSnapshot(previous, source, reviews.localSession)
      incoming = legacyReviewSnapshot(incoming, output[position]!, reviews.archiveSession)
    }
    const merged = mergeFact(previous, incoming)
    if (reviews && isObservedWeakPoint(merged)) {
      replayReviewSchedule(merged, [previous, incoming])
      mergeReviewImprovement(merged, previous, incoming, reviews.scoredSessions)
    }
    output[position] = merged
  }
  // A single pre-fix archive can already contain both copies of a scored session.
  if (reviews) {
    for (const point of output) {
      if (isObservedWeakPoint(point)) correctUnsupportedPraise(point, reviews.scoredSessions)
    }
    return combineObservedAndPredicted(coalescePredictions(output))
  }
  return output
}

function mergeBehaviorSignals(local: CandidateProfile['behavior_signals'], archive: CandidateProfile['behavior_signals']): CandidateProfile['behavior_signals'] {
  const output = clone(local || {})
  for (const [signalId, incoming] of Object.entries(archive || {})) {
    const current = output[signalId]
    output[signalId] = current && typeof current === 'object' ? mergeFact(current, incoming) : clone(incoming)
  }
  return output
}

function mergeTopicMastery(local: CandidateProfile['topic_mastery'], archive: CandidateProfile['topic_mastery']): CandidateProfile['topic_mastery'] {
  const output = clone(local || {})
  for (const [topic, incoming] of Object.entries(archive || {})) {
    const current = output[topic]
    if (!current || typeof current !== 'object') { output[topic] = clone(incoming); continue }
    const newer = recency(incoming) > recency(current) ? incoming : current
    const merged = mergeGeneric(current, incoming) as Record<string, unknown>
    Object.assign(merged, clone(newer))
    merged.session_count = Math.max(Number(current.session_count || 0), Number(incoming.session_count || 0))
    output[topic] = merged
  }
  return output
}

export function mergeProfiles(local: CandidateProfile, archive: CandidateProfile): CandidateProfile {
  const output = clone(local) as CandidateProfile
  const special = new Set(['weak_points', 'strong_points', 'behavior_signals', 'topic_mastery', 'stats', 'view_marker', 'updated_at', 'last_consolidation_at', '_pending_memory', '_pending_reconcile_clear', '_linked_score_sessions'])
  for (const [key, value] of Object.entries(archive)) if (!special.has(key)) output[key] = mergeGeneric(output[key], value)
  // A pending snapshot and its extraction must travel together, never merge their entry arrays.
  for (const [sessionId, pending] of Object.entries(archive._pending_memory || {})) {
    if (Object.hasOwn((local.session_extractions || {}) as object, sessionId) || local._pending_memory?.[sessionId]) continue
    if (!Object.hasOwn((archive.session_extractions || {}) as object, sessionId)) continue
    output._pending_memory ||= {}
    output._pending_memory[sessionId] = clone(pending)
  }
  const pendingClear = Array.isArray(local._pending_reconcile_clear)
    ? local._pending_reconcile_clear.filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
    : []
  const pinnedLocalSessions = new Set([...Object.keys(local._pending_memory || {}), ...pendingReconcileSessions(local), ...pendingClear])
  if (pinnedLocalSessions.size) {
    const extractions = (output.session_extractions ||= {}) as Record<string, unknown>
    for (const sessionId of pinnedLocalSessions) {
      const original = (local.session_extractions as Record<string, unknown> | undefined)?.[sessionId]
      if (original !== undefined) extractions[sessionId] = clone(original)
    }
  }
  const scoredSessions = linkedScoreSessions(local, archive)
  if (scoredSessions.size) output._linked_score_sessions = [...scoredSessions].sort()
  output.weak_points = mergeFacts(local.weak_points, archive.weak_points, {
    localSession: legacySessionByDay(local), archiveSession: legacySessionByDay(archive), scoredSessions,
  }) as CandidateProfile['weak_points']
  output.strong_points = mergeFacts(local.strong_points, archive.strong_points) as CandidateProfile['strong_points']
  output.behavior_signals = mergeBehaviorSignals(local.behavior_signals, archive.behavior_signals)
  output.topic_mastery = mergeTopicMastery(local.topic_mastery, archive.topic_mastery)
  output.stats = mergeGeneric(local.stats || {}, archive.stats || {}) as CandidateProfile['stats']
  for (const key of ['total_sessions', 'total_answers', 'resume_sessions', 'drill_sessions', 'job_prep_sessions', 'recording_sessions', 'copilot_sessions']) output.stats[key] = Math.max(Number(local.stats?.[key] || 0), Number(archive.stats?.[key] || 0))
  if (local.view_marker) output.view_marker = clone(local.view_marker); else if (archive.view_marker) output.view_marker = clone(archive.view_marker)
  output.last_consolidation_at = [local.last_consolidation_at, archive.last_consolidation_at].sort().at(-1) || ''
  output.updated_at = [local.updated_at, archive.updated_at].sort().at(-1) || ''
  return output
}
