import type { TopicMap } from '../knowledge/model.ts'
import type { CandidateProfile, WeakPoint } from './model.ts'
import { isObservedWeakPoint, normalizePredictionText, PREDICTION_CONFIRMED, predictionHistory, predictionKey } from './predicted-weak-points.ts'
import { correctUnsupportedPraise, linkedScoreSessions, preserveLegacyImprovement, reviewDecision } from './review-evidence.ts'
import { attributeLegacyReviews, legacyReviewSnapshot, legacySessionByDay, replayReviewSchedule, sm2Update } from './spaced-repetition.ts'

export const WEAK_POINT_SIMILARITY = 0.75
export const REVIEW_SIMILARITY = 0.6
export const STRONG_POINT_SIMILARITY = 0.8
export const CONSOLIDATION_ARCHIVE_PREFIX = 'superseded by consolidation: '

type StrongPoint = CandidateProfile['strong_points'][number]
type HistoryEntry = Record<string, unknown>

function text(value: unknown): string { return typeof value === 'string' ? value.trim() : '' }

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function parseTimestamp(value: unknown): number {
  if (typeof value !== 'string' || !value.trim()) return NaN
  const sqlite = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?$/.test(value)
  return Date.parse(sqlite ? value.replace(' ', 'T') + 'Z' : value)
}

function codePointCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

export function normalizePointText(value: string): string {
  // Fold full-width ASCII and strip whitespace/punctuation while keeping
  // language-defining symbols (# and +) that distinguish C, C# and C++.
  return value.normalize('NFC').replace(/[！-～]/gu, char => char.normalize('NFKC'))
    .toLocaleLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, match => match.replace(/[^#+]/g, ''))
}

export function cosineSimilarity(left: Float32Array | undefined, right: Float32Array | undefined): number {
  if (!left || !right || left.length !== right.length || !left.length) return -1
  let dot = 0; let leftNorm = 0; let rightNorm = 0
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!
    const b = right[index]!
    dot += a * b
    leftNorm += a * a
    rightNorm += b * b
  }
  return leftNorm > 1e-12 && rightNorm > 1e-12 ? dot / Math.sqrt(leftNorm * rightNorm) : -1
}

export function topicOwners(topics: TopicMap): Map<string, string | undefined> {
  const owners = new Map<string, string | undefined>()
  for (const [key, topic] of Object.entries(topics)) {
    for (const label of [topic.name, topic.dir]) {
      if (label) owners.set(label, owners.has(label) && owners.get(label) !== key ? undefined : key)
    }
  }
  for (const key of Object.keys(topics)) owners.set(key, key)
  return owners
}

function canonicalTopic(topic: unknown, owners: ReadonlyMap<string, string | undefined>): string {
  const value = text(topic)
  if (!value || value === '综合') return ''
  return owners.get(value) ?? value
}

function compatibleDomain(left: Record<string, unknown>, right: Record<string, unknown>, owners: ReadonlyMap<string, string | undefined>): boolean {
  const leftTopic = canonicalTopic(left.topic, owners)
  const rightTopic = canonicalTopic(right.topic, owners)
  return !leftTopic || !rightTopic || leftTopic === rightTopic
}

function isEligibleStrongPoint(point: Record<string, unknown>): boolean {
  return point.axis !== 'performance' && point.source !== 'consolidated'
}

function isEligiblePrediction(point: Record<string, unknown>): boolean {
  return point.source === 'predicted' && point.axis !== 'performance'
}

export function reconcileSessionIds(item: Record<string, unknown>): string[] {
  if (!Array.isArray(item.needs_reconcile)) return []
  return [...new Set(item.needs_reconcile.filter((value): value is string => typeof value === 'string' && Boolean(value.trim())).map(value => value.trim()))]
}

export function pendingReconcileSessions(profile: CandidateProfile): Set<string> {
  const sessions = new Set<string>()
  for (const point of profile.weak_points || []) {
    if (!isObservedWeakPoint(point)) continue
    for (const sessionId of reconcileSessionIds(point)) sessions.add(sessionId)
  }
  for (const point of profile.strong_points || []) {
    if (!isEligibleStrongPoint(point)) continue
    for (const sessionId of reconcileSessionIds(point)) sessions.add(sessionId)
  }
  return sessions
}

export type ReconcileSnapshot = {
  texts: string[]
  hasMarkedWeak: boolean
  hasMarkedStrong: boolean
  hasPredictions: boolean
  markedWeakSessions: string[]
}

export function collectReconcileSnapshot(profile: CandidateProfile): ReconcileSnapshot {
  const weakPoints = profile.weak_points || []
  const strongPoints = profile.strong_points || []
  const markedWeakSessions = new Set<string>()
  let hasMarkedWeak = false
  let hasPredictions = false
  for (const point of weakPoints) {
    if (isEligiblePrediction(point)) hasPredictions = true
    if (!isObservedWeakPoint(point)) continue
    const sessions = reconcileSessionIds(point)
    if (sessions.length) {
      hasMarkedWeak = true
      for (const sessionId of sessions) markedWeakSessions.add(sessionId)
    }
  }
  const hasMarkedStrong = strongPoints.some(point => isEligibleStrongPoint(point) && reconcileSessionIds(point).length > 0)
  const texts = new Set<string>()
  if (hasMarkedWeak) {
    for (const point of weakPoints) {
      if ((isObservedWeakPoint(point) || isEligiblePrediction(point)) && text(point.point)) texts.add(text(point.point))
    }
  }
  if (hasMarkedStrong) {
    for (const point of strongPoints) {
      if (isEligibleStrongPoint(point) && text(point.point)) texts.add(text(point.point))
    }
  }
  return {
    texts: [...texts],
    hasMarkedWeak,
    hasMarkedStrong,
    hasPredictions,
    markedWeakSessions: [...markedWeakSessions],
  }
}

function observedTextsMatch(left: string, right: string, vectors: ReadonlyMap<string, Float32Array>, threshold: number): boolean {
  const leftKey = normalizePointText(left)
  const rightKey = normalizePointText(right)
  if (leftKey && leftKey === rightKey) return true
  return cosineSimilarity(vectors.get(text(left)), vectors.get(text(right))) >= threshold
}

function comparePrimary<T extends Record<string, unknown> & { point: string }>(
  left: { item: T; index: number; marked: boolean },
  right: { item: T; index: number; marked: boolean },
): number {
  const leftTime = parseTimestamp(left.item.first_seen)
  const rightTime = parseTimestamp(right.item.first_seen)
  const leftValid = Number.isFinite(leftTime)
  const rightValid = Number.isFinite(rightTime)
  if (leftValid !== rightValid) return leftValid ? -1 : 1
  if (leftValid && rightValid && leftTime !== rightTime) return leftTime - rightTime
  if (left.marked !== right.marked) return left.marked ? 1 : -1
  return codePointCompare(left.item.point, right.item.point)
    || codePointCompare(text(left.item.topic), text(right.item.topic))
    || left.index - right.index
}

type Node<T> = { item: T; index: number; marked: boolean }

function connectedMergeComponents<T extends Record<string, unknown> & { point: string }>(
  items: readonly T[],
  eligible: (item: T) => boolean,
  owners: ReadonlyMap<string, string | undefined>,
  vectors: ReadonlyMap<string, Float32Array>,
  threshold: number,
): { safeGroups: Array<Node<T>[]>; ambiguousNodes: Set<T> } {
  const nodes: Node<T>[] = []
  items.forEach((item, index) => {
    if (eligible(item)) nodes.push({ item, index, marked: reconcileSessionIds(item).length > 0 })
  })
  const edges = new Map<number, Set<number>>()
  for (let i = 0; i < nodes.length; i += 1) edges.set(i, new Set())
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const a = nodes[i]!
      const b = nodes[j]!
      if (!a.marked && !b.marked) continue
      if (!compatibleDomain(a.item, b.item, owners)) continue
      if (!observedTextsMatch(a.item.point, b.item.point, vectors, threshold)) continue
      edges.get(i)!.add(j)
      edges.get(j)!.add(i)
    }
  }
  const visited = new Set<number>()
  const safeGroups: Array<Node<T>[]> = []
  const ambiguousNodes = new Set<T>()
  for (let i = 0; i < nodes.length; i += 1) {
    if (visited.has(i)) continue
    const queue = [i]
    const component: Node<T>[] = []
    visited.add(i)
    while (queue.length) {
      const current = queue.shift()!
      component.push(nodes[current]!)
      for (const next of edges.get(current)!) {
        if (!visited.has(next)) {
          visited.add(next)
          queue.push(next)
        }
      }
    }
    if (component.length < 2) continue
    const unmarkedCount = component.filter(node => !node.marked).length
    let safe = unmarkedCount <= 1
    if (safe) {
      // Every pair in the merge group must be directly domain-compatible and
      // above the similarity threshold so unrelated points never merge transitively.
      for (let a = 0; a < component.length && safe; a += 1) {
        for (let b = a + 1; b < component.length; b += 1) {
          if (!compatibleDomain(component[a]!.item, component[b]!.item, owners)
            || !observedTextsMatch(component[a]!.item.point, component[b]!.item.point, vectors, threshold)) {
            safe = false
            break
          }
        }
      }
    }
    if (safe) {
      component.sort(comparePrimary)
      safeGroups.push(component)
    } else {
      for (const node of component) ambiguousNodes.add(node.item)
    }
  }
  return { safeGroups, ambiguousNodes }
}

function historyArray(point: Record<string, unknown>): HistoryEntry[] {
  if (!Array.isArray(point.history)) point.history = []
  return point.history as HistoryEntry[]
}

function appendUniqueHistory(target: HistoryEntry[], incoming: readonly HistoryEntry[]): void {
  const seen = new Set(target.map(canonical))
  for (const entry of incoming) {
    const key = canonical(entry)
    if (!seen.has(key)) {
      seen.add(key)
      target.push(structuredClone(entry))
    }
  }
}

function sortHistoryChronologically(entries: HistoryEntry[]): HistoryEntry[] {
  return entries
    .map((entry, index) => ({ entry, index, time: parseTimestamp(entry?.date) }))
    .sort((left, right) => {
      const leftTime = Number.isFinite(left.time) ? left.time : -Infinity
      const rightTime = Number.isFinite(right.time) ? right.time : -Infinity
      if (leftTime !== rightTime) return leftTime < rightTime ? -1 : 1
      return left.index - right.index
    })
    .map(({ entry }) => entry)
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function trackedReviewsReproduceSr(point: Record<string, unknown>): boolean {
  if (!isObjectRecord(point.sr) || !Object.keys(point.sr).length || !Array.isArray(point.history)) return false
  const hasUntracked = point.history.some(entry => entry?.event === 'reviewed' && !entry.prediction_only && entry.sm2 !== true)
  if (hasUntracked) return false
  const tracked = point.history.filter((entry): entry is HistoryEntry & { session_id: string; score: number; date: string } =>
    entry?.event === 'reviewed' && !entry.prediction_only && entry.sm2 === true
    && typeof entry.session_id === 'string' && typeof entry.score === 'number' && Number.isFinite(entry.score)
    && typeof entry.date === 'string' && Number.isFinite(Date.parse(entry.date)))
  if (!tracked.length || new Set(tracked.map(entry => entry.session_id)).size !== tracked.length) return false
  const ordered = [...tracked].sort((a, b) => Date.parse(a.date) - Date.parse(b.date) || Number(a.score < 5) - Number(b.score < 5) || codePointCompare(a.session_id, b.session_id))
  const rebuilt = ordered.reduce((state, entry) => sm2Update(state, entry.score, new Date(entry.date)), {} as Record<string, unknown>)
  return Object.keys(rebuilt).every(key => rebuilt[key] === (point.sr as Record<string, unknown>)[key])
}

function prepareObservedForReplay(
  point: WeakPoint,
  peers: readonly WeakPoint[],
  sessionByDay: ReturnType<typeof legacySessionByDay>,
  isDuplicate: boolean,
): Record<string, unknown> {
  let copy = attributeLegacyReviews(structuredClone(point), sessionByDay)
  if (copy.sr_baseline == null) {
    const candidates = peers.length ? peers : [{} as WeakPoint]
    for (const peer of candidates) {
      copy = legacyReviewSnapshot(copy, peer, sessionByDay)
      if (copy.sr_baseline != null) break
    }
  }
  if (copy.sr_baseline == null && trackedReviewsReproduceSr(copy)) copy = { ...copy, sr_baseline: {} }
  if (copy.sr_baseline == null && isDuplicate && reconcileSessionIds(point).length > 0) copy = { ...copy, sr_baseline: {} }
  return copy
}

function negativeObservationSessions(point: Record<string, unknown>): Set<string> {
  const sessions = new Set<string>()
  for (const entry of Array.isArray(point.history) ? point.history : []) {
    if (!entry || entry.prediction_only || entry.event !== 'reviewed') continue
    const sessionId = text(entry.session_id)
    if (!sessionId) continue
    const score = typeof entry.score === 'number' && Number.isFinite(entry.score) ? entry.score : undefined
    if (entry.negative_evidence === true || (score !== undefined && score < 5)) sessions.add(sessionId)
  }
  return sessions
}

function mergedTimesSeen(sources: readonly Record<string, unknown>[]): number {
  let rawSum = 0
  const sessionCounts = new Map<string, number>()
  for (const source of sources) {
    const count = typeof source.times_seen === 'number' && Number.isFinite(source.times_seen) ? Math.max(0, source.times_seen) : 1
    rawSum += count
    for (const sessionId of negativeObservationSessions(source)) {
      sessionCounts.set(sessionId, (sessionCounts.get(sessionId) ?? 0) + 1)
    }
  }
  let duplicates = 0
  for (const count of sessionCounts.values()) {
    if (count > 1) duplicates += count - 1
  }
  return Math.max(1, rawSum - duplicates, sessionCounts.size)
}

function latestArchiveTimestamp(point: Record<string, unknown>): number {
  let latest = parseTimestamp(point.archived_at)
  for (const entry of Array.isArray(point.history) ? point.history : []) {
    if (entry?.event !== 'archived') continue
    const at = parseTimestamp(entry.date)
    if (Number.isFinite(at) && (!Number.isFinite(latest) || at > latest)) latest = at
  }
  return latest
}

function latestActiveObservationTimestamp(point: Record<string, unknown>): number {
  let latest = Math.max(
    Number.isFinite(parseTimestamp(point.last_seen)) ? parseTimestamp(point.last_seen) : -Infinity,
    Number.isFinite(parseTimestamp(point.first_seen)) ? parseTimestamp(point.first_seen) : -Infinity,
  )
  for (const entry of Array.isArray(point.history) ? point.history : []) {
    if (!entry || entry.prediction_only) continue
    const at = parseTimestamp(entry.date)
    if (!Number.isFinite(at)) continue
    const score = typeof entry.score === 'number' && Number.isFinite(entry.score) ? entry.score : undefined
    const isActiveObs = entry.event === 'unarchived'
      || (entry.event === 'reviewed' && (entry.negative_evidence === true || (score !== undefined && score < 5)))
    if (isActiveObs && at > latest) latest = at
  }
  return latest === -Infinity ? NaN : latest
}

function pickDate(values: readonly unknown[], mode: 'earliest' | 'latest'): string | undefined {
  let bestString: string | undefined
  let bestTime = mode === 'earliest' ? Infinity : -Infinity
  for (const value of values) {
    if (typeof value !== 'string' || !value.trim()) continue
    const time = parseTimestamp(value)
    if (!Number.isFinite(time)) continue
    if (mode === 'earliest' ? time < bestTime : time > bestTime) {
      bestTime = time
      bestString = value
    }
  }
  return bestString
}

function archivedByPatterns(point: WeakPoint): Set<string> {
  const names = new Set<string>()
  for (const entry of Array.isArray(point.history) ? point.history : []) {
    if (entry?.event === 'archived' && typeof entry.reason === 'string' && entry.reason.startsWith(CONSOLIDATION_ARCHIVE_PREFIX)) {
      names.add(entry.reason.slice(CONSOLIDATION_ARCHIVE_PREFIX.length))
    }
  }
  return names
}

function mergeObservedGroup(
  group: readonly Node<WeakPoint>[],
  owners: ReadonlyMap<string, string | undefined>,
  sessionByDay: ReturnType<typeof legacySessionByDay>,
  scoredSessions: ReadonlySet<string>,
  now: string,
): { merged: WeakPoint; renames: Array<{ from: string; to: string; patterns: Set<string> }> } {
  const items = group.map(node => node.item)
  const main = items[0]!
  const dups = items.slice(1)
  const preparedMain = prepareObservedForReplay(main, dups, sessionByDay, false)
  const preparedDups = dups.map(dup => prepareObservedForReplay(dup, [main], sessionByDay, true))
  const preparedAll = [preparedMain, ...preparedDups]

  const mainBase = preparedMain.sr_baseline ?? preparedMain.sr
  const mainHasBaseline = isObjectRecord(mainBase) && Object.keys(mainBase).length > 0
  const replaySources = mainHasBaseline
    ? [preparedMain, ...preparedDups.map(dup => ({ ...dup, sr_baseline: {} }))]
    : preparedAll

  const merged = structuredClone(preparedMain) as WeakPoint
  if (!canonicalTopic(merged.topic, owners)) {
    const specific = dups.find(dup => canonicalTopic(dup.topic, owners))
    if (specific?.topic) merged.topic = specific.topic
  }
  const earliest = pickDate(items.map(item => item.first_seen), 'earliest')
  if (earliest) merged.first_seen = earliest
  const latest = pickDate(items.flatMap(item => [item.last_seen, item.first_seen]), 'latest')
  if (latest) merged.last_seen = latest
  merged.times_seen = mergedTimesSeen(preparedAll)

  const entries = historyArray(merged)
  for (const dup of preparedDups) appendUniqueHistory(entries, Array.isArray(dup.history) ? dup.history as HistoryEntry[] : [])
  for (const source of replaySources) preserveLegacyImprovement(source, entries)

  replayReviewSchedule(merged, replaySources)

  const mergedEntries = historyArray(merged)
  const wasImproved = Boolean(main.improved)
  const decision = reviewDecision(merged, { linkedScoreSessions: scoredSessions })
  if (decision) {
    if (decision.kind === 'neutral') {
      merged.improved = false
    } else {
      const improved = decision.kind !== 'negative'
      const effectiveDate = new Date(decision.at).toISOString()
      merged.improved = improved
      if (improved) merged.improved_at = effectiveDate
      if (improved !== wasImproved) {
        const event = improved ? 'improved' : 'regressed'
        if (!mergedEntries.some(entry => entry?.event === event && entry.session_id === decision.id && entry.date === effectiveDate)) {
          mergedEntries.push({ date: effectiveDate, event, session_id: decision.id, ...(decision.evidence ? { evidence: decision.evidence } : {}) })
        }
      }
    }
  }
  if (merged.improved) correctUnsupportedPraise(merged, scoredSessions)

  const archivedSources = preparedAll.filter(source => source.archived === true)
  const activeSources = preparedAll.filter(source => source.archived !== true)
  if (!archivedSources.length) {
    merged.archived = false
    delete merged.archived_at
    delete merged.archived_reason
  } else if (!activeSources.length) {
    const latestArchived = [...archivedSources].sort((left, right) => {
      const lt = latestArchiveTimestamp(left)
      const rt = latestArchiveTimestamp(right)
      return (Number.isFinite(rt) ? rt : -Infinity) - (Number.isFinite(lt) ? lt : -Infinity)
    })[0]!
    merged.archived = true
    if (latestArchived.archived_at !== undefined) merged.archived_at = latestArchived.archived_at
    if (latestArchived.archived_reason !== undefined) merged.archived_reason = latestArchived.archived_reason
  } else {
    const latestArchived = [...archivedSources].sort((left, right) => {
      const lt = latestArchiveTimestamp(left)
      const rt = latestArchiveTimestamp(right)
      return (Number.isFinite(rt) ? rt : -Infinity) - (Number.isFinite(lt) ? lt : -Infinity)
    })[0]!
    const archiveTime = latestArchiveTimestamp(latestArchived)
    const activeTime = Math.max(...activeSources.map(source => {
      const at = latestActiveObservationTimestamp(source)
      return Number.isFinite(at) ? at : -Infinity
    }))
    if (main.archived) {
      if (!Number.isFinite(archiveTime) || activeTime === -Infinity || activeTime >= archiveTime) {
        merged.archived = false
        delete merged.archived_at
        delete merged.archived_reason
        historyArray(merged).push({ date: now, event: 'unarchived' })
      }
    } else if (latestArchived.archived_reason === 'superseded_by_consolidation' && Number.isFinite(archiveTime) && (activeTime === -Infinity || archiveTime > activeTime)) {
      merged.archived = true
      if (latestArchived.archived_at !== undefined) merged.archived_at = latestArchived.archived_at
      merged.archived_reason = latestArchived.archived_reason
    } else {
      merged.archived = false
      delete merged.archived_at
      delete merged.archived_reason
    }
  }

  delete merged.needs_reconcile
  merged.history = sortHistoryChronologically(historyArray(merged))

  const renames = dups
    .filter(dup => dup.point !== merged.point)
    .map(dup => ({ from: dup.point, to: merged.point, patterns: archivedByPatterns(dup) }))
  return { merged, renames }
}

function isExplicitExtractionSession(source: WeakPoint, sessionId: string, profile: CandidateProfile): boolean {
  const extractions = isObjectRecord(profile.session_extractions) ? profile.session_extractions : undefined
  const extraction = extractions && isObjectRecord(extractions[sessionId]) ? extractions[sessionId] as Record<string, unknown> : undefined
  if (extraction && Array.isArray(extraction.weak_points)) {
    const sourceKey = normalizePointText(source.point)
    const extractedMatches = extraction.weak_points.some(item =>
      isObjectRecord(item) && Boolean(text(item.point)) && normalizePointText(text(item.point)) === sourceKey)
    if (!extractedMatches) return false
  }
  const sessionEntries = (Array.isArray(source.history) ? source.history : [])
    .filter(entry => isObjectRecord(entry) && !entry.prediction_only && text(entry.session_id) === sessionId)
  if (sessionEntries.length) {
    return sessionEntries.some(entry => entry.event === 'reviewed' && entry.negative_evidence === true)
  }
  return true
}

export type SessionRoleResolution =
  | { status: 'known'; role: string }
  | { status: 'unknown' }

function matchUniquePrediction(
  query: string,
  roleResolution: SessionRoleResolution,
  predictions: readonly WeakPoint[],
  vectors: ReadonlyMap<string, Float32Array>,
): WeakPoint | undefined {
  const unlabelled = predictions.filter(point => !text(point.topic) || text(point.topic) === '综合')
  let groups: ReadonlyArray<readonly WeakPoint[]>
  if (roleResolution.status === 'unknown') {
    groups = [unlabelled]
  } else if (roleResolution.role && roleResolution.role !== '综合') {
    groups = [
      predictions.filter(point => predictionKey(point.topic, '') === predictionKey(roleResolution.role, '')),
      unlabelled,
    ]
  } else {
    groups = [predictions]
  }
  const identity = normalizePredictionText(query)
  const queryVector = vectors.get(text(query))
  for (const group of groups) {
    if (!group.length) continue
    const exact = identity ? group.filter(candidate => normalizePredictionText(candidate.point) === identity) : []
    if (exact.length) return exact.length === 1 ? exact[0] : undefined
    const [best, next] = group
      .map(candidate => ({ candidate, similarity: cosineSimilarity(queryVector, vectors.get(text(candidate.point))) }))
      .filter(match => match.similarity >= WEAK_POINT_SIMILARITY)
      .sort((left, right) => right.similarity - left.similarity)
    if (best) return !next || best.similarity - next.similarity > 1e-6 ? best.candidate : undefined
  }
  return undefined
}

function applyPredictionConfirmation(target: WeakPoint, prediction: WeakPoint, now: string): void {
  const entries = historyArray(target)
  appendUniqueHistory(entries, predictionHistory(prediction.history))
  const confirmedEvent: HistoryEntry = { date: now, event: PREDICTION_CONFIRMED, role: prediction.topic, prediction: prediction.point }
  const alreadyRecorded = entries.some(entry =>
    entry?.event === PREDICTION_CONFIRMED
    && predictionKey(entry.role, typeof entry.prediction === 'string' ? entry.prediction : '') === predictionKey(prediction.topic, prediction.point))
  if (!alreadyRecorded) entries.push(confirmedEvent)
  target.history = sortHistoryChronologically(entries)
}

function rewriteConsolidates(
  weakPoints: WeakPoint[],
  renames: ReadonlyArray<{ from: string; to: string; patterns: Set<string> }>,
): void {
  if (!renames.length) return
  const survivingObservedTexts = new Set(weakPoints.filter(isObservedWeakPoint).map(point => point.point))
  for (const pattern of weakPoints) {
    if (pattern.source !== 'consolidated' || !Array.isArray(pattern.consolidates)) continue
    const map = new Map<string, string>()
    for (const rename of renames) {
      if (!survivingObservedTexts.has(rename.from) || rename.patterns.has(pattern.point)) {
        map.set(rename.from, rename.to)
      }
    }
    if (!map.size || !pattern.consolidates.some(raw => typeof raw === 'string' && map.has(raw))) continue
    const renamedTargets = new Set<string>()
    const next: string[] = []
    for (const raw of pattern.consolidates) {
      if (typeof raw !== 'string') continue
      const mapped = map.get(raw)
      if (mapped !== undefined) {
        if (next.includes(mapped)) continue
        renamedTargets.add(mapped)
        next.push(mapped)
      } else {
        if (renamedTargets.has(raw)) continue
        next.push(raw)
      }
    }
    pattern.consolidates = next
  }
}

export type ReconcileResult = {
  touchedSessions: string[]
  pendingClearSessions: string[]
  hasRemainingForCurrent: boolean
}

export function reconcileProfile(
  profile: CandidateProfile,
  options: {
    vectors: ReadonlyMap<string, Float32Array>
    topics: TopicMap
    sessionRoles: ReadonlyMap<string, SessionRoleResolution>
    currentSessionId: string
    includeCurrentInPendingClear?: boolean
    now: string
  },
): ReconcileResult {
  const { vectors, topics, sessionRoles, currentSessionId, includeCurrentInPendingClear = false, now } = options
  const owners = topicOwners(topics)
  const sessionByDay = legacySessionByDay(profile)
  const scoredSessions = linkedScoreSessions(profile)
  const touchedSessions = new Set<string>()

  // Phase 1: Reconcile observed weak points.
  const weakBefore = profile.weak_points || []
  const weakResult = connectedMergeComponents(weakBefore, isObservedWeakPoint, owners, vectors, WEAK_POINT_SIMILARITY)
  const replacedWeak = new Map<WeakPoint, WeakPoint>()
  const removedWeak = new Set<WeakPoint>()
  const allRenames: Array<{ from: string; to: string; patterns: Set<string> }> = []
  type ExtractionClaim = { target: WeakPoint; queryText: string; sessionId: string }
  const claims: ExtractionClaim[] = []

  for (const group of weakResult.safeGroups) {
    const { merged, renames } = mergeObservedGroup(group, owners, sessionByDay, scoredSessions, now)
    allRenames.push(...renames)
    const primary = group[0]!.item
    replacedWeak.set(primary, merged)
    for (const node of group.slice(1)) removedWeak.add(node.item)
    // Each session can only confirm predictions using texts explicitly extracted
    // in that same session, never borrowing wording from other sessions or anchors.
    const seenClaims = new Set<string>()
    for (const node of group) {
      for (const sid of reconcileSessionIds(node.item)) {
        touchedSessions.add(sid)
        if (isExplicitExtractionSession(node.item, sid, profile)) {
          const key = `${sid}\0${node.item.point}`
          if (!seenClaims.has(key)) {
            seenClaims.add(key)
            claims.push({ target: merged, queryText: node.item.point, sessionId: sid })
          }
        }
      }
    }
  }

  // Also collect standalone marked observed weak points (no observed merge partner)
  // so they can still confirm matching JD predictions (S-8e).
  for (const point of weakBefore) {
    if (!isObservedWeakPoint(point) || replacedWeak.has(point) || removedWeak.has(point)) continue
    const sessions = reconcileSessionIds(point)
    if (!sessions.length) continue
    for (const sid of sessions) {
      touchedSessions.add(sid)
      if (!weakResult.ambiguousNodes.has(point) && isExplicitExtractionSession(point, sid, profile)) {
        claims.push({ target: point, queryText: point.point, sessionId: sid })
      }
    }
    delete point.needs_reconcile
  }

  profile.weak_points = weakBefore.flatMap(point => {
    if (removedWeak.has(point)) return []
    return [replacedWeak.get(point) ?? point]
  })
  rewriteConsolidates(profile.weak_points, allRenames)

  // Phase 2: Confirm matching JD predictions from explicitly extracted observations (S-8e).
  const predictions = profile.weak_points.filter(isEligiblePrediction)
  if (predictions.length && claims.length) {
    const predictionClaimants = new Map<WeakPoint, Set<WeakPoint>>()
    for (const claim of claims) {
      const roleResolution = sessionRoles.get(claim.sessionId) ?? { status: 'unknown' }
      const matched = matchUniquePrediction(claim.queryText, roleResolution, predictions, vectors)
      if (!matched) continue
      const targets = predictionClaimants.get(matched) ?? new Set<WeakPoint>()
      targets.add(claim.target)
      predictionClaimants.set(matched, targets)
    }
    const confirmedPredictions = new Set<WeakPoint>()
    for (const [prediction, targets] of predictionClaimants) {
      if (targets.size !== 1) continue
      const [target] = targets
      applyPredictionConfirmation(target!, prediction, now)
      confirmedPredictions.add(prediction)
    }
    if (confirmedPredictions.size) {
      profile.weak_points = profile.weak_points.filter(point => !confirmedPredictions.has(point))
    }
  }

  // Phase 3: Reconcile strong points.
  const strongBefore = profile.strong_points || []
  const strongResult = connectedMergeComponents(strongBefore, isEligibleStrongPoint, owners, vectors, STRONG_POINT_SIMILARITY)
  const removedStrong = new Set<StrongPoint>()
  for (const group of strongResult.safeGroups) {
    const primary = group[0]!.item
    const dups = group.slice(1).map(node => node.item)
    if (!canonicalTopic(primary.topic, owners)) {
      const specific = dups.find(dup => canonicalTopic(dup.topic, owners))
      if (specific?.topic) primary.topic = specific.topic
    }
    const earliest = pickDate(group.map(node => node.item.first_seen), 'earliest')
    if (earliest) primary.first_seen = earliest
    for (const node of group) {
      for (const sid of reconcileSessionIds(node.item)) touchedSessions.add(sid)
    }
    delete primary.needs_reconcile
    for (const dup of dups) removedStrong.add(dup)
  }
  for (const point of strongBefore) {
    if (!isEligibleStrongPoint(point) || removedStrong.has(point)) continue
    const sessions = reconcileSessionIds(point)
    if (!sessions.length) continue
    for (const sid of sessions) touchedSessions.add(sid)
    delete point.needs_reconcile
  }
  profile.strong_points = strongBefore.filter(point => !removedStrong.has(point))

  // Phase 4: Track reconciled sessions until their profile_extract_failed flag is cleared.
  const remainingReconcile = pendingReconcileSessions(profile)
  const pendingClearSessions: string[] = []
  const extractions = isObjectRecord(profile.session_extractions) ? profile.session_extractions as Record<string, unknown> : undefined
  for (const sessionId of touchedSessions) {
    if (remainingReconcile.has(sessionId)) continue
    if (sessionId !== currentSessionId || includeCurrentInPendingClear) {
      pendingClearSessions.push(sessionId)
    }
    if (!profile._pending_memory?.[sessionId] && extractions && Object.hasOwn(extractions, sessionId)) {
      const cached = extractions[sessionId]
      delete extractions[sessionId]
      extractions[sessionId] = cached
    }
  }
  if (pendingClearSessions.length) {
    const existing = Array.isArray(profile._pending_reconcile_clear)
      ? profile._pending_reconcile_clear.filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
      : []
    profile._pending_reconcile_clear = [...new Set([...existing, ...pendingClearSessions])]
  }
  return {
    touchedSessions: [...touchedSessions],
    pendingClearSessions,
    hasRemainingForCurrent: remainingReconcile.has(currentSessionId),
  }
}
