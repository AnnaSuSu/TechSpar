import { assertContextActive, type RequestContext } from '../kernel/context.ts'
import { AppError, AuthenticationError } from '../kernel/errors.ts'
import { parseJsonResponse } from '../kernel/json.ts'
import { enumValue, finiteNumber, objectArray, record, requiredText, textValue, StructuredOutputError } from '../kernel/structured-output.ts'
import { STRUCTURED_CHAT_OPTIONS } from '../provider/ports.ts'
import type { AfterReviewResult, CandidateProfilePort, ProfileSummaryOptions } from '../interview/ports.ts'
import { hasSavedResumeOverall, resumeOverall } from '../interview/structured-review.ts'
import type { InterviewSession, TaskRecord } from '../interview/model.ts'
import type { TopicMap } from '../knowledge/model.ts'
import { fill } from '../interview/prompts.ts'
import { defaultProfile, type CandidateProfile, type PendingProfileMemory, type ProfileViewMarker, type RetrospectiveResult, type WeakPoint } from './model.ts'
import { salience, wasLastFeedbackRefuted } from './prompt-profile.ts'
import { coalescePredictions } from './merge.ts'
import { archiveExpiredPredictions, isActiveObservedWeakPoint, isActivePrediction, isObservedWeakPoint, normalizePredictionText, PREDICTION_CONFIRMED, PREDICTION_DISPROVED, predictionHistory, predictionKey, predictionRole } from './predicted-weak-points.ts'
import { collectReconcileSnapshot, CONSOLIDATION_ARCHIVE_PREFIX, cosineSimilarity, normalizePointText, pendingReconcileSessions, reconcileProfile, REVIEW_SIMILARITY, STRONG_POINT_SIMILARITY, topicOwners, WEAK_POINT_SIMILARITY, type SessionRoleResolution } from './reconcile.ts'
import { decisiveScore, replayReviewSchedule } from './spaced-repetition.ts'
import { correctUnsupportedPraise, linkedScoreSessions, preserveLegacyImprovement, reviewDecision, reviewEvidenceDate } from './review-evidence.ts'
import type { ProfileDependencies, ProfileMemorySearchResult, ProfileUseCases } from './ports.ts'

export { sm2Update } from './spaced-repetition.ts'

const INFER_ROLE_PROMPT = `根据以下简历内容，推断候选人最可能应聘的岗位名称。给出一个具体岗位，12 个汉字以内；学生可带实习生或校招后缀。只返回岗位名称，不要解释。\n\n{resume}`
const EXTRACT_PROMPT = `你是面试教练分析引擎。根据本次面试记录提取结构化洞察。不要把表达习惯混入知识弱点，不得编造记录中没有的事实。\n\n模式：{mode}\n领域：{topic}\n对话：\n{transcript}\n\n逐题评分：\n{scores}\n\n现有行为信号（尽量复用 ID）：\n{existing_behavior_signals}\n\n复盘：\n{review}\n\n只返回 JSON：{"session_summary":"摘要","weak_points":[{"point":"具体知识薄弱点","topic":"领域"}],"strong_points":[{"point":"具体知识强项","topic":"领域"}],"behavior_signals":[{"action":"ADD|UPDATE|IMPROVE|NOOP","id":"reasoning.example","namespace":"reasoning","polarity":"negative","description":"行为描述","snippet":"本次新证据","evidence_snippet":"改善证据"}],"topic_mastery":{"notes":"掌握情况"},"avg_score":7,"dimension_scores":{"technical_depth":7,"project_articulation":7,"communication":7,"problem_solving":7}}。仅 resume 模式返回四维 dimension_scores，其他模式省略。avg_score 为有效维度的平均分，保留一位小数。行为信号按 action 提供内容：ADD 必须有非空 description 和 snippet；UPDATE 必须有非空 snippet；IMPROVE 必须有非空 evidence_snippet；NOOP 不应用变更。各 action 不适用的文本字段可以省略或填空字符串，但不能使用 null、对象或数组。`
const RETROSPECTIVE_PROMPT = `你是面试教练，请基于「{topic_name}」的多次训练历史生成一份适合窄卡片阅读的 Markdown 回顾。总结整体诊断、逐题得分与依据、进步趋势、稳定强项、反复薄弱点，并给出下一轮训练计划。每个判断必须能在历史中找到依据，不得编造训练记录之外的事实。

当前掌握度：{mastery}

训练历史：
{history}

## 输出要求

- 只输出 Markdown 正文，不要解释生成过程，不要包裹在代码块中。
- 禁止使用 Markdown 表格，不要输出任何由「|」分隔的表格行。当前页面适合窄卡片，表格会降低可读性。
- 只使用当前页面稳定支持的基础 Markdown：标题（#、##、###）、粗体、斜体、无序列表（-）、引用（>）、行内代码、代码块和分割线。
- 不要使用 GFM 表格、任务清单、删除线、HTML、JSX、Mermaid 或数学公式。
- 一级标题只用于报告标题；下面固定使用以下四个二级标题，标题文字必须完全一致：

## 总体诊断

用 2-4 句说明当前掌握度、最近表现和最核心的问题；随后分别用粗体标签「稳定强项」和「反复薄弱点」列出有历史证据支持的内容。必要时使用无序列表，但不要使用有序列表。

## 逐题复盘

先写一句「逐题得分与依据」，然后每道题使用一个独立的粗体行，不要再使用三级或更深标题。格式如下：

**Q1 · 题目或考查点 · 7/10**

- **考查点：** [知识点]
- **关键依据：** [基于回答的具体判断，1-2句话]
- **遗漏与改进：** [最重要的遗漏和下一步改进]

题目较多时，每道题保持简洁；不要把多道题合并到同一段。没有作答的题目明确写「未作答」，不要推测原因。

## 进步趋势

用简短段落或无序列表说明与历史记录相比的变化。只有在至少两次训练记录能够支持时，才描述“进步”“退步”或“稳定”。

## 下一轮训练计划

用 3-5 条无序列表给出按优先级排列的练习动作，每条都要对应前面的薄弱点或遗漏点。

如果历史中没有足够证据支持某个部分，明确写「暂无足够记录」，不要用泛泛的夸奖或推测代替。`
const CONSOLIDATION_PROMPT = `你是面试教练的模式识别引擎。仅从下列活跃薄弱点中归纳跨至少两个领域、比原观察更抽象、可被后续证据证伪的稳定规律。宁可返回空数组，不要编造。\n\n{weak_points}\n\n只返回 JSON：{"patterns":[{"statement":"40字以内的规律","supporting_wp_indices":[0,2],"topic":"cross_cutting","confidence":0.8}]}`

const BEHAVIOR_NAMESPACES = new Set(['reasoning', 'narrative', 'communication', 'metacognition'])
const BEHAVIOR_ID = /^([a-z_]+)\.([a-z][a-z0-9_]*)$/
const MEMORY_HALF_LIFE_DAYS = 14
const MEMORY_DECAY_WEIGHT = 0.3
const MEMORY_CANDIDATE_COUNT = 20
const MEMORY_ITEM_CHARS = 600
const MEMORY_CONTEXT_CHARS = 2000
const CONSOLIDATION_MIN_ACTIVE = 5
const CONSOLIDATION_COOLDOWN_MS = 24 * 60 * 60 * 1000
const MAX_RECONCILE_ATTEMPTS = 3

class StaleReconcileSnapshot extends Error {}
type VectorBatch = { vectors: Map<string, Float32Array>; failed: boolean }

function id(context: RequestContext): string { if (!context.userId) throw new AuthenticationError(); return context.userId }
function object(value: unknown): Record<string, unknown> { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {} }
function number(value: unknown): number | undefined { return typeof value === 'number' && Number.isFinite(value) ? value : undefined }
function text(value: unknown): string { return typeof value === 'string' ? value.trim() : '' }

function validateProfileObservation(value: unknown, path: string, weak: boolean): void {
  const item = record(value, path)
  requiredText(item.point, `${path}.point`)
  if (item.topic !== undefined) requiredText(item.topic, `${path}.topic`)
  if (item.score !== undefined) finiteNumber(item.score, `${path}.score`, 0, 10)
  if (item.confidence !== undefined) finiteNumber(item.confidence, `${path}.confidence`, 0, 1)
  // These known persisted fields survive observation spreads. Check them before
  // any write, while preserving genuinely unknown provider extensions.
  for (const field of ['first_seen', 'last_seen', 'improved_at', 'archived_at', 'archived_reason', 'source', 'axis']) {
    if (item[field] !== undefined) textValue(item[field], `${path}.${field}`)
  }
  if (item.times_seen !== undefined) finiteNumber(item.times_seen, `${path}.times_seen`)
  for (const field of ['improved', 'archived', ...(weak ? ['user_acknowledged'] : [])]) {
    if (item[field] !== undefined && typeof item[field] !== 'boolean') throw new StructuredOutputError('expected a boolean', `${path}.${field}`)
  }
  if (item.history !== undefined) {
    objectArray(item.history, `${path}.history`).forEach((event, index) => {
      for (const field of ['date', 'event', 'evidence']) if (event[field] !== undefined) textValue(event[field], `${path}.history[${index}].${field}`)
      if (event.score !== undefined) finiteNumber(event.score, `${path}.history[${index}].score`, 0, 10)
    })
  }
  if (weak && item.sr !== undefined) {
    const sr = record(item.sr, `${path}.sr`)
    for (const field of ['interval_days', 'ease_factor', 'repetitions', 'last_score']) if (sr[field] !== undefined) finiteNumber(sr[field], `${path}.sr.${field}`)
    if (sr.next_review !== undefined) textValue(sr.next_review, `${path}.sr.next_review`)
  }
  if (weak && item.consolidates !== undefined) {
    if (!Array.isArray(item.consolidates)) throw new StructuredOutputError('expected an array', `${path}.consolidates`)
    item.consolidates.forEach((point, index) => textValue(point, `${path}.consolidates[${index}]`))
  }
  if (item.needs_reconcile !== undefined) {
    if (!Array.isArray(item.needs_reconcile)) throw new StructuredOutputError('expected an array', `${path}.needs_reconcile`)
    item.needs_reconcile.forEach((sessionId, index) => textValue(sessionId, `${path}.needs_reconcile[${index}]`))
  }
}

function validateProfileExtraction(value: unknown): Record<string, unknown> {
  const source = record(value)
  requiredText(source.session_summary, 'session_summary')
  for (const field of ['weak_points', 'strong_points', 'behavior_signals']) if (!Array.isArray(source[field])) throw new StructuredOutputError('expected an array', field)
  const weakPoints = source.weak_points as unknown[]
  const strongPoints = source.strong_points as unknown[]
  for (const [name, items] of [['weak_points', weakPoints], ['strong_points', strongPoints] ] as const) {
    items.forEach((raw, index) => validateProfileObservation(raw, `${name}[${index}]`, name === 'weak_points'))
  }
  const behaviorSignals = source.behavior_signals as unknown[]
  const behaviorIds = new Set<string>()
  behaviorSignals.forEach((raw, index) => {
    const item = record(raw, `behavior_signals[${index}]`)
    const action = enumValue(item.action, ['ADD', 'UPDATE', 'IMPROVE', 'NOOP'] as const, `behavior_signals[${index}].action`)
    const signalId = requiredText(item.id, `behavior_signals[${index}].id`)
    if (behaviorIds.has(signalId)) throw new StructuredOutputError('IDs must be unique', `behavior_signals[${index}].id`)
    behaviorIds.add(signalId)
    const match = signalId.match(BEHAVIOR_ID)
    if (!match || !BEHAVIOR_NAMESPACES.has(match[1]!)) throw new StructuredOutputError('invalid behavior signal id', `behavior_signals[${index}].id`)
    if (item.namespace !== undefined) {
      requiredText(item.namespace, `behavior_signals[${index}].namespace`)
      if (item.namespace !== match[1]) throw new StructuredOutputError('namespace must match id', `behavior_signals[${index}].namespace`)
    } else item.namespace = match[1]
    if (item.polarity !== undefined) enumValue(item.polarity, ['positive', 'negative'] as const, `behavior_signals[${index}].polarity`)
    for (const field of ['description', 'snippet', 'evidence_snippet']) if (item[field] !== undefined) textValue(item[field], `behavior_signals[${index}].${field}`)
    if (action === 'ADD') requiredText(item.description, `behavior_signals[${index}].description`)
    if (action === 'ADD' || action === 'UPDATE') requiredText(item.snippet, `behavior_signals[${index}].snippet`)
    if (action === 'IMPROVE') requiredText(item.evidence_snippet, `behavior_signals[${index}].evidence_snippet`)
  })
  if (source.avg_score !== undefined) finiteNumber(source.avg_score, 'avg_score', 0, 10)
  if (source.dimension_scores !== undefined) {
    const dimensions = record(source.dimension_scores, 'dimension_scores')
    for (const [key, value] of Object.entries(dimensions)) finiteNumber(value, `dimension_scores.${key}`, 0, 10)
  }
  if (source.topic_mastery !== undefined) {
    const mastery = record(source.topic_mastery, 'topic_mastery')
    for (const [topic, raw] of Object.entries(mastery)) {
      // The extraction prompt permits a compact top-level { notes } object
      // when no per-topic mastery details are available.
      if (topic === 'notes' && typeof raw === 'string') continue
      const item = record(raw, `topic_mastery.${topic}`)
      if (item.score !== undefined) finiteNumber(item.score, `topic_mastery.${topic}.score`, 0, 100)
      if (item.coverage !== undefined) finiteNumber(item.coverage, `topic_mastery.${topic}.coverage`, 0, 1)
      if (item.notes !== undefined) requiredText(item.notes, `topic_mastery.${topic}.notes`)
    }
  }
  return source
}

function validateConsolidation(value: unknown, active: readonly WeakPoint[]): Array<Record<string, unknown>> {
  const source = record(value)
  if (!Array.isArray(source.patterns)) throw new StructuredOutputError('expected an array', 'patterns')
  return source.patterns.map((raw, index) => {
    const item = record(raw, `patterns[${index}]`)
    const statement = requiredText(item.statement, `patterns[${index}].statement`)
    if (statement.length > 80) throw new StructuredOutputError('must be at most 80 characters', `patterns[${index}].statement`)
    if (!Array.isArray(item.supporting_wp_indices)) throw new StructuredOutputError('expected an array', `patterns[${index}].supporting_wp_indices`)
    const indexes = item.supporting_wp_indices.map((rawIndex, itemIndex) => {
      if (!Number.isInteger(rawIndex) || (rawIndex as number) < 0 || (rawIndex as number) >= active.length) throw new StructuredOutputError('invalid weak point index', `patterns[${index}].supporting_wp_indices[${itemIndex}]`)
      return rawIndex as number
    })
    if (new Set(indexes).size !== indexes.length || indexes.length < 2) throw new StructuredOutputError('must contain at least two unique weak point indexes', `patterns[${index}].supporting_wp_indices`)
    if (new Set(indexes.map((itemIndex) => active[itemIndex]?.topic).filter(Boolean)).size < 2) throw new StructuredOutputError('must span at least two topics', `patterns[${index}].supporting_wp_indices`)
    if (item.topic !== undefined) requiredText(item.topic, `patterns[${index}].topic`)
    if (item.confidence !== undefined) finiteNumber(item.confidence, `patterns[${index}].confidence`, 0, 1)
    return item
  })
}

// Reserve room for both lists even when the narrative alone fills the item.
// Apply the same rule to old insight rows when rendering them for the model.
function boundedInsight(content: string, limit: number): string {
  if (content.length <= limit) return content
  const lines = content.split(/\n(?=薄弱点：|强项：)/u)
  const summary = /^(薄弱点：|强项：)/u.test(lines[0]!) ? '' : lines.shift()!
  const points = lines.slice(0, 2).map(line => line.slice(0, Math.floor(limit / 3))).join('\n')
  return [summary.slice(0, limit - points.length - (points ? 1 : 0)), points].filter(Boolean).join('\n')
}

function sessionMemory(extraction: Record<string, unknown>, session: InterviewSession, createdAt: string): PendingProfileMemory {
  const weak = (Array.isArray(extraction.weak_points) ? extraction.weak_points : []).map(object).filter(item => text(item.point))
  const strong = (Array.isArray(extraction.strong_points) ? extraction.strong_points : []).map(object).filter(item => text(item.point))
  const summary = text(extraction.session_summary)
  const insight = boundedInsight([summary, weak.length ? `薄弱点：${weak.map(item => text(item.point)).join('、')}` : '', strong.length ? `强项：${strong.map(item => text(item.point)).join('、')}` : ''].filter(Boolean).join('\n'), MEMORY_CONTEXT_CHARS)
  const entries: PendingProfileMemory['entries'] = []
  if (summary) entries.push({ chunkType: 'session_summary', content: summary, topic: session.topic || undefined, metadata: { mode: session.mode } })
  if (insight) entries.push({ chunkType: 'insight', content: insight, topic: session.topic || undefined, metadata: { mode: session.mode } })
  return { createdAt, entries }
}

function pendingClearSessions(profile: CandidateProfile): Set<string> {
  if (!Array.isArray(profile._pending_reconcile_clear)) return new Set()
  return new Set(profile._pending_reconcile_clear.filter((value): value is string => typeof value === 'string' && Boolean(value.trim())))
}

function addPendingClear(profile: CandidateProfile, sessionId: string): void {
  const existing = Array.isArray(profile._pending_reconcile_clear)
    ? profile._pending_reconcile_clear.filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
    : []
  profile._pending_reconcile_clear = [...new Set([...existing, sessionId])]
}

function trimExtractions(profile: CandidateProfile): void {
  const extractions = object(profile.session_extractions)
  const pendingReconcile = pendingReconcileSessions(profile)
  const pendingClear = pendingClearSessions(profile)
  const completed = Object.keys(extractions).filter(key => !profile._pending_memory?.[key] && !pendingReconcile.has(key) && !pendingClear.has(key))
  for (const stale of completed.slice(0, -100)) delete extractions[stale]
}

function hasUsableNorm(vector: Float32Array): boolean {
  let norm = 0
  for (let index = 0; index < vector.length; index += 1) {
    const value = vector[index]!
    if (!Number.isFinite(value)) return false
    norm += value * value
  }
  return norm > 1e-12
}

function bestTextMatch(query: string, candidates: readonly string[], vectors: Map<string, Float32Array>, threshold: number): number | undefined {
  const key = normalizePointText(query)
  const exact = key ? candidates.findIndex((candidate) => normalizePointText(candidate) === key) : -1
  if (exact >= 0) return exact
  const queryVector = vectors.get(text(query))
  let best: number | undefined; let score = threshold
  candidates.forEach((candidate, index) => { const similarity = cosineSimilarity(queryVector, vectors.get(text(candidate))); if (similarity >= score) { score = similarity; best = index } })
  return best
}

function history(point: Record<string, unknown>): Array<Record<string, unknown>> {
  if (!Array.isArray(point.history)) point.history = []
  return point.history as Array<Record<string, unknown>>
}

function unarchive(point: WeakPoint, now: string): void {
  point.archived = false
  delete point.archived_at
  delete point.archived_reason
  history(point).push({ date: now, event: 'unarchived' })
}

function confirmPrediction(point: WeakPoint, prediction: WeakPoint, topic: string, now: string): void {
  const entries = predictionHistory(prediction.history)
  const role = prediction.topic
  if (point === prediction) {
    point.history = entries
    if (point.archived) unarchive(point, now)
    Object.assign(point, { source: 'observed', topic, archived: false, improved: false, first_seen: now, last_seen: now, times_seen: 0, sr: {} })
    delete point.improved_at
    delete point.sr_baseline
  } else {
    history(point).push(...entries)
  }
  history(point).push({ date: now, event: PREDICTION_CONFIRMED, role, prediction: prediction.point })
}

function applyPredictionScore(point: WeakPoint, score: ScoredObservation, sessionId: string, date: string, now: string): void {
  if (point.archived && score.score >= 5) return
  const entries = history(point)
  if (entries.some(entry => entry?.session_id === sessionId)) return
  entries.push({ date, event: 'prediction_reviewed', session_id: sessionId, score: score.score, evidence: score.evidence })
  if (!point.archived && score.score >= 8) {
    Object.assign(point, { archived: true, archived_at: now, archived_reason: PREDICTION_DISPROVED })
  }
}

function supportingTexts(pattern: WeakPoint): string[] {
  return Array.isArray(pattern.consolidates) ? pattern.consolidates.filter((value): value is string => typeof value === 'string') : []
}

function restoreSupportingPoints(points: WeakPoint[], refuted: WeakPoint, now: string): void {
  const byText = new Map<string, WeakPoint[]>(supportingTexts(refuted).map(text => [text, []]))
  const namedByPattern = new Map<string, Set<WeakPoint>>()
  for (const point of points) {
    const observations = byText.get(point.point)
    if (!observations || point.source === 'consolidated') continue
    observations.push(point)
    for (const entry of Array.isArray(point.history) ? point.history : []) {
      if (entry?.event === 'archived' && typeof entry.reason === 'string' && entry.reason.startsWith(CONSOLIDATION_ARCHIVE_PREFIX)) {
        const name = entry.reason.slice(CONSOLIDATION_ARCHIVE_PREFIX.length)
        if (!namedByPattern.has(name)) namedByPattern.set(name, new Set())
        namedByPattern.get(name)!.add(point)
      }
    }
  }

  function coveredBy(pattern: WeakPoint): Set<WeakPoint> {
    const covered = new Set(namedByPattern.get(pattern.point))
    // Each named observation accounts for one support reference from this pattern.
    // An unresolved legacy reference can belong to any observation with that text.
    const namedCounts = new Map<string, number>()
    for (const point of covered) namedCounts.set(point.point, (namedCounts.get(point.point) ?? 0) + 1)
    for (const text of supportingTexts(pattern)) {
      const count = namedCounts.get(text) ?? 0
      if (count > 0) {
        namedCounts.set(text, count - 1)
      } else {
        for (const point of byText.get(text) ?? []) covered.add(point)
      }
    }
    return covered
  }

  const toRestore = coveredBy(refuted)
  for (const pattern of points) {
    if (pattern.source !== 'consolidated' || pattern.archived || pattern.improved) continue
    for (const point of coveredBy(pattern)) toRestore.delete(point)
  }
  for (const point of toRestore) {
    if (point.archived && point.archived_reason === 'superseded_by_consolidation') unarchive(point, now)
  }
}

function matchesExistingPattern(pattern: WeakPoint, statement: string, support: Set<string>): boolean {
  if (pattern.source !== 'consolidated') return false
  if (!pattern.archived) return pattern.point === statement
  if (pattern.archived_reason !== 'user_refuted') return false
  if (pattern.point === statement) return true
  const previous = new Set(supportingTexts(pattern))
  return previous.size === support.size && [...previous].every(text => support.has(text))
}

function behaviorSummary(profile: CandidateProfile): string {
  const entries = Object.entries(profile.behavior_signals)
  if (!entries.length) return '暂无'
  return entries.slice(0, 20).map(([key, value]) => `- ${key} [${value.improved ? '已改善' : value.polarity || 'negative'}] 出现 ${value.times_seen || 1} 次：${value.description || ''}`).join('\n')
}

function hydrate(value: CandidateProfile): CandidateProfile {
  const base = defaultProfile()
  return {
    ...base, ...value,
    topic_mastery: value.topic_mastery || {}, weak_points: value.weak_points || [], strong_points: value.strong_points || [], behavior_signals: value.behavior_signals || {},
    communication: { ...base.communication, ...(value.communication || {}) },
    thinking_patterns: { ...base.thinking_patterns, ...(value.thinking_patterns || {}) },
    stats: { ...base.stats, ...(value.stats || {}), score_history: value.stats?.score_history || [] },
  }
}

function prepare(profile: CandidateProfile): void {
  const base = defaultProfile()
  profile.weak_points ||= []; profile.strong_points ||= []; profile.behavior_signals ||= {}; profile.topic_mastery ||= {}
  profile.stats = { ...base.stats, ...(profile.stats || {}), score_history: profile.stats?.score_history || [] }
}

type ScoredObservation = { text: string; domains: string[]; score: number; evidence: string }

function scoredObservations(session: InterviewSession): ScoredObservation[] {
  const questions = new Map(session.questions.map((question) => [String(question.id), question]))
  const topics = new Map<string, { point: string; domain: string }>()
  if (session.mode === 'recording' && Array.isArray(session.overall?.topics_covered)) {
    for (const raw of session.overall.topics_covered) {
      const item = object(raw)
      if (item.id != null && text(item.topic)) topics.set(String(item.id), { point: text(item.topic), domain: text(item.domain) })
    }
  }
  return session.scores.flatMap((raw) => {
    const score = number(raw.score); if (score === undefined) return []
    const id = String(raw.question_id)
    const question = questions.get(id)
    const recorded = topics.get(id)
    const weak = object(raw.weak_point)
    const point = text(raw.weak_point) || text(weak.point) || text(question?.focus_area) || text(question?.question) || recorded?.point
    if (!point) return []
    const domains = [text(weak.topic), text(question?.topic), recorded?.domain || '']
    return [{ text: point, domains, score, evidence: `${question?.question || point} (${score}/10)` }]
  })
}

type ReviewCandidate = { text: string; target: WeakPoint }
function storedName(target: WeakPoint): ReviewCandidate { return { text: target.point, target } }

type ReviewEvidence = {
  extracted?: { evidence: string; score: number }
  scored?: ScoredObservation
  strength?: string
}

function applyReviewEvidence(point: WeakPoint, { extracted, scored, strength }: ReviewEvidence, sessionId: string, date: string, now: string, scoredSessions: ReadonlySet<string>): void {
  const entries = history(point)
  if (entries.some(entry => entry?.session_id === sessionId && !entry.prediction_only)) return
  preserveLegacyImprovement(point, entries)

  const review = scored ?? extracted
  if (review) {
    const negative = Boolean(extracted) || review.score < 5
    const evidence = extracted?.evidence ?? review.evidence
    if (negative) {
      if (extracted && point.archived) unarchive(point, now)
      const at = Date.parse(date)
      if (!point.first_seen || Date.parse(point.first_seen) > at) point.first_seen = date
      if (!(Date.parse(point.last_seen || '') > at)) point.last_seen = date
      point.times_seen = Number(point.times_seen ?? 1) + 1
    }
    entries.push({ date, event: 'reviewed', session_id: sessionId, score: review.score, evidence, sm2: true, ...(negative && { negative_evidence: true }) })
    replayReviewSchedule(point)
    if (!negative && review.score < 8) {
      correctUnsupportedPraise(point, scoredSessions)
      return
    }
  } else if (strength) {
    entries.push({ date, event: 'positive_evidence', session_id: sessionId, evidence: strength })
  }
  const decision = reviewDecision(point, { linkedScoreSessions: scoredSessions, freshPraiseId: !review && strength ? sessionId : undefined })
  if (!decision) return
  if (decision.kind === 'neutral') {
    point.improved = false
    return
  }
  const improved = decision.kind !== 'negative'
  const effectiveDate = new Date(decision.at).toISOString()
  if (Boolean(point.improved) === improved && (!improved || point.improved_at === effectiveDate)) return
  point.improved = improved
  if (improved) point.improved_at = effectiveDate
  const event = improved ? 'improved' : 'regressed'
  if (!entries.some(entry => entry?.event === event && entry.session_id === decision.id && entry.date === effectiveDate)) {
    entries.push({ date: effectiveDate, event, session_id: decision.id, evidence: decision.evidence })
  }
}

function applyBehaviorOps(profile: CandidateProfile, rawOps: unknown[], sessionId: string, now: string): void {
  for (const raw of rawOps) {
    const op = object(raw); const action = text(op.action).toUpperCase()
    if (!action || action === 'NOOP') continue
    const signalId = text(op.id); const match = signalId.match(BEHAVIOR_ID)
    if (!match || !BEHAVIOR_NAMESPACES.has(match[1]!)) continue
    const current = profile.behavior_signals[signalId]
    if (action === 'ADD' && !current) {
      const snippet = text(op.snippet)
      profile.behavior_signals[signalId] = {
        namespace: match[1], polarity: op.polarity === 'positive' ? 'positive' : 'negative', description: text(op.description),
        first_seen: now, last_seen: now, times_seen: 1, improved: false,
        examples: snippet ? [{ session_id: sessionId, date: now, snippet }] : [],
      }
      continue
    }
    if ((action === 'ADD' || action === 'UPDATE') && current) {
      const snippet = text(op.snippet)
      current.times_seen = Number(current.times_seen || 0) + 1; current.last_seen = now
      if (current.improved) { current.improved = false; history(current).push({ date: now, event: 'regressed', ...(snippet ? { evidence: snippet } : {}) }) }
      if (snippet) {
        const examples = Array.isArray(current.examples) ? current.examples as Array<Record<string, unknown>> : []
        examples.push({ session_id: sessionId, date: now, snippet }); current.examples = examples.slice(-5)
      }
      continue
    }
    if (action === 'IMPROVE' && current) {
      current.improved = true; current.improved_at = now
      history(current).push({ date: now, event: 'improved', evidence: text(op.evidence_snippet) })
    }
  }
}

function sessionScore(session: InterviewSession): { score?: number; coverage: number } {
  const values = session.scores.flatMap((raw) => {
    const score = number(raw.score); if (score === undefined) return []
    const difficulty = Math.max(1, number(raw.difficulty) || 1)
    return [{ score, difficulty }]
  })
  const coverage = session.questions.length ? Math.min(1, values.length / session.questions.length) : 1
  if (!values.length) return { coverage }
  const weight = values.reduce((sum, value) => sum + value.difficulty, 0)
  return { score: Math.round(values.reduce((sum, value) => sum + value.score * value.difficulty, 0) / weight * 100) / 10, coverage }
}

function updateMastery(profile: CandidateProfile, session: InterviewSession, extraction: Record<string, unknown>, now: string): void {
  if (!session.topic) return
  const rawMastery = object(extraction.topic_mastery)
  const mastery = Object.keys(object(rawMastery[session.topic])).length ? object(rawMastery[session.topic]) : rawMastery
  const actual = sessionScore(session)
  const score = number(mastery.score) ?? actual.score
  const current = profile.topic_mastery[session.topic] ||= {}
  if (score !== undefined) {
    const count = Math.max(0, Number(current.session_count || 0))
    const previous = number(current.score) ?? Number(current.level || 0) * 20
    const coverage = Math.min(1, Math.max(0.1, number(mastery.coverage) ?? actual.coverage))
    const weight = Math.max(0.15, 1 / (count + 1)) * coverage
    current.score = Math.round((previous * (1 - weight) + score * weight) * 10) / 10
    current.session_count = count + 1
    delete current.level
  }
  if (text(mastery.notes)) current.notes = text(mastery.notes)
  current.last_assessed = now
}

function roundedAverage(values: number[]): number | undefined {
  return values.length ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length * 10) / 10 : undefined
}

function updateStats(profile: CandidateProfile, session: InterviewSession, extraction: Record<string, unknown>, now: string): void {
  const stats = profile.stats
  stats.total_sessions = Number(stats.total_sessions || 0) + 1
  const countKey = ({ resume: 'resume_sessions', topic_drill: 'drill_sessions', jd_prep: 'job_prep_sessions', recording: 'recording_sessions', copilot: 'copilot_sessions' } as const)[session.mode]
  stats[countKey] = Number(stats[countKey] || 0) + 1
  const scoredAnswers = session.scores.filter((raw) => number(raw.score) !== undefined).length
  const answerCount = scoredAnswers || session.transcript.filter((message) => message.role === 'user' && message.content.trim()).length
  stats.total_answers = Number(stats.total_answers || 0) + answerCount

  const overall = object(session.overall)
  const numericScores = session.scores.map((raw) => number(raw.score)).filter((value): value is number => value !== undefined)
  const avg = number(overall.avg_score) ?? number(extraction.avg_score) ?? roundedAverage(numericScores)
  if (avg === undefined) return
  const storedDimensions = object(overall.dimension_scores)
  const dimensions = Object.fromEntries(Object.entries(Object.keys(storedDimensions).length ? storedDimensions : object(extraction.dimension_scores)).filter(([, value]) => number(value) !== undefined))
  const entry = { date: now.slice(0, 10), mode: session.mode, topic: session.topic, avg_score: avg, session_id: session.session_id, ...(Object.keys(dimensions).length ? { dimension_scores: dimensions } : {}) }
  stats.score_history.push(entry)

  const windows: Record<string, [string, number]> = { topic_drill: ['drill_avg_score', 20], resume: ['resume_avg_score', 10], jd_prep: ['job_prep_avg_score', 10], recording: ['recording_avg_score', 20], copilot: ['copilot_avg_score', 10] }
  for (const [mode, [key, window]] of Object.entries(windows)) {
    const value = roundedAverage(stats.score_history.filter((item) => item.mode === mode).map((item) => number(item.avg_score)).filter((item): item is number => item !== undefined).slice(-window))
    if (value !== undefined) stats[key] = value
  }
  stats.avg_score = roundedAverage(stats.score_history.map((item) => number(item.avg_score)).filter((item): item is number => item !== undefined).slice(-30)) || 0
  const recentDimensions = stats.score_history.filter((item) => Object.keys(object(item.dimension_scores)).length).slice(-5)
  if (recentDimensions.length) {
    const keys = new Set(recentDimensions.flatMap((item) => Object.keys(object(item.dimension_scores))))
    stats.dimension_scores = Object.fromEntries([...keys].flatMap((key) => {
      const value = roundedAverage(recentDimensions.map((item) => number(object(item.dimension_scores)[key])).filter((item): item is number => item !== undefined))
      return value === undefined ? [] : [[key, value]]
    }))
  }
}

export class ProfileService implements ProfileUseCases, CandidateProfilePort {
  constructor(private readonly deps: ProfileDependencies) {}

  private async profile(userId: string): Promise<CandidateProfile> {
    const profile = hydrate(await this.deps.repository.load(userId))
    profile.weak_points = coalescePredictions(profile.weak_points)
    return profile
  }

  private updateProfile<T>(userId: string, mutate: (profile: CandidateProfile, now: string) => T | Promise<T>): Promise<T> {
    return this.deps.repository.update(userId, (profile) => {
      const now = new Date().toISOString()
      profile.weak_points = coalescePredictions(profile.weak_points || [])
      archiveExpiredPredictions(profile.weak_points, now)
      return mutate(profile, now)
    })
  }

  private context(userId: string, operation: string, parent?: RequestContext): RequestContext {
    return { ...parent, requestId: `profile:${operation}:${userId}`, userId, signal: parent?.signal || new AbortController().signal }
  }

  private async vectorsFor(userId: string, values: readonly string[], operation: string, context = this.context(userId, operation)): Promise<VectorBatch> {
    const texts = [...new Set(values.map((value) => value.trim()).filter(Boolean))]
    if (!texts.length) return { vectors: new Map(), failed: false }
    try {
      const vectors = await this.deps.embeddings.embed(this.context(userId, operation, context), texts)
      await assertContextActive(context)
      const dimension = vectors[0]?.length || 0
      if (vectors.length !== texts.length || !dimension || vectors.some(vector => !vector || vector.length !== dimension || !hasUsableNorm(vector))) {
        return { vectors: new Map(), failed: true }
      }
      return { vectors: new Map(texts.map((value, index) => [value, vectors[index]!])), failed: false }
    } catch {
      await assertContextActive(context)
      return { vectors: new Map(), failed: true }
    }
  }

  async semanticHistory(userId: string, topic: string, query = `${topic} 面试薄弱点 常见错误`, topK = 3, context = this.context(userId, 'memory-search')): Promise<ProfileMemorySearchResult[]> {
    await assertContextActive(context)
    const available = await this.deps.vectors.hasSearchableMemories?.(userId).catch(() => false)
    await assertContextActive(context)
    if (available === false) return []
    const [queryVector] = await this.deps.embeddings.embed(context, [query]).catch(() => [])
    await assertContextActive(context)
    if (!queryVector || !hasUsableNorm(queryVector)) return []
    // Resolve ownership after embedding so a concurrent delete cannot leave a stale snapshot.
    const rows = await this.deps.vectors.listProfileMemories({ userId, chunkTypes: ['session_summary', 'insight'] }).catch(() => [])
    await assertContextActive(context)
    const now = Date.now()
    type SessionHit = { best: ProfileMemorySearchResult; summary?: ProfileMemorySearchResult }
    const sessions = new Map<string, SessionHit>()
    for (const row of rows) {
      if (!row.sessionId || !row.content.trim()) continue
      if (row.embedding.length !== queryVector.length || !hasUsableNorm(row.embedding)) continue
      const timestamp = Date.parse(row.createdAt)
      const age = Number.isFinite(timestamp) ? Math.max(0, (now - timestamp) / 86_400_000) : Infinity
      const decay = MEMORY_DECAY_WEIGHT * (0.5 ** (age / MEMORY_HALF_LIFE_DAYS)) + (1 - MEMORY_DECAY_WEIGHT)
      const score = cosineSimilarity(queryVector, row.embedding) * decay
      if (!Number.isFinite(score)) continue
      const candidate = {
        sessionId: row.sessionId, chunkType: row.chunkType, content: row.content, createdAt: row.createdAt,
        ...(row.topic && { topic: row.topic }), score,
      }
      const hit: SessionHit = sessions.get(row.sessionId) ?? { best: candidate }
      if (score > hit.best.score) hit.best = candidate
      if (row.chunkType === 'session_summary' && (!hit.summary || score > hit.summary.score)) hit.summary = candidate
      sessions.set(row.sessionId, hit)
    }
    // An insight may match even when its session's narrative is orthogonal to the query.
    const matches = [...sessions.values()].filter(hit => hit.best.score > 0)
      .map(({ best, summary }) => summary ? { ...summary, score: best.score } : best)
    const seen = new Set<string>()
    return matches.sort((a, b) => b.score - a.score).slice(0, MEMORY_CANDIDATE_COUNT).filter(row => {
      const content = row.content.trim()
      if (seen.has(content)) return false
      seen.add(content)
      return true
    }).slice(0, Math.max(1, topK))
  }

  async discardPendingMemory(userId: string, sessionId: string): Promise<boolean> {
    if (!Object.hasOwn((await this.deps.repository.load(userId))._pending_memory || {}, sessionId)) return false
    return this.deps.repository.update(userId, profile => {
      if (!Object.hasOwn(profile._pending_memory || {}, sessionId)) return false
      delete profile._pending_memory?.[sessionId]
      if (!Object.keys(profile._pending_memory || {}).length) delete profile._pending_memory
      trimExtractions(profile)
      return true
    })
  }

  private async projectSessionMemory(userId: string, sessionId: string, pending: PendingProfileMemory | undefined, context: RequestContext, deferCurrentClear = false): Promise<void> {
    if (!pending) return
    if (this.deps.vectors.hasSessionMemorySource && !await this.deps.vectors.hasSessionMemorySource(userId, sessionId)) {
      await this.discardPendingMemory(userId, sessionId)
      return
    }
    const entries = pending.entries.filter(entry => entry.chunkType !== 'weak_point')
    // Unlike optional semantic matching, this write must succeed as a whole or remain retryable.
    const vectors = entries.length ? await this.deps.embeddings.embed(this.context(userId, 'memory-write', context), entries.map(entry => entry.content)) : []
    const dimension = vectors[0]?.length || 0
    if (vectors.length !== entries.length || vectors.some(vector => !dimension || !vector || vector.length !== dimension || !hasUsableNorm(vector))) {
      throw new Error('Invalid memory embeddings')
    }
    await assertContextActive(context)
    await this.deps.vectors.replaceSessionMemories({
      userId, sessionId,
      entries: entries.map((entry, index) => ({ ...entry, sessionId, embedding: vectors[index]!, createdAt: pending.createdAt })),
    })
    // A crash before this acknowledgement is safe: the next attempt replaces the same session.
    await this.updateProfile(userId, async profile => {
      await assertContextActive(context)
      delete profile._pending_memory?.[sessionId]
      if (!Object.keys(profile._pending_memory || {}).length) delete profile._pending_memory
      // Keep a just-recovered session in the recent completed cache, even if it failed long ago.
      const extractions = object(profile.session_extractions)
      if (deferCurrentClear && Object.hasOwn(extractions, sessionId) && !pendingReconcileSessions(profile).has(sessionId)) {
        addPendingClear(profile, sessionId)
      }
      if (Object.hasOwn(extractions, sessionId)) {
        const extraction = extractions[sessionId]
        delete extractions[sessionId]
        extractions[sessionId] = extraction
      }
      trimExtractions(profile)
    })
  }

  async setSessionClearPending(input: { userId: string; sessionId: string; pending: boolean; context?: RequestContext }): Promise<void> {
    const context = this.context(input.userId, `clear-state:${input.sessionId}`, input.context)
    await assertContextActive(context)
    const snapshot = await this.profile(input.userId)
    const isPending = pendingClearSessions(snapshot).has(input.sessionId)
    if (!input.pending) {
      if (!isPending) return
      await this.updateProfile(input.userId, async (profile) => {
        await assertContextActive(context)
        if (pendingReconcileSessions(profile).has(input.sessionId) || profile._pending_memory?.[input.sessionId]) return
        const remaining = (profile._pending_reconcile_clear || []).filter(sessionId => sessionId !== input.sessionId)
        if (remaining.length) profile._pending_reconcile_clear = remaining
        else delete profile._pending_reconcile_clear
        const extractions = object(profile.session_extractions)
        if (Object.hasOwn(extractions, input.sessionId)) {
          const cached = extractions[input.sessionId]
          delete extractions[input.sessionId]
          extractions[input.sessionId] = cached
        }
        trimExtractions(profile)
      })
      return
    }
    if (
      isPending
      || !Object.hasOwn(object(snapshot.session_extractions), input.sessionId)
      || pendingReconcileSessions(snapshot).has(input.sessionId)
      || snapshot._pending_memory?.[input.sessionId]
    ) return
    await this.updateProfile(input.userId, async (profile) => {
      await assertContextActive(context)
      if (
        !Object.hasOwn(object(profile.session_extractions), input.sessionId)
        || pendingReconcileSessions(profile).has(input.sessionId)
        || profile._pending_memory?.[input.sessionId]
      ) return
      addPendingClear(profile, input.sessionId)
    })
  }

  private async flushPendingReconcileClear(userId: string, currentSessionId: string, skipCurrent: boolean, context: RequestContext): Promise<boolean> {
    if (typeof this.deps.sessions?.updateMeta !== 'function') return false
    const snapshot = await this.profile(userId)
    const pending = Array.isArray(snapshot._pending_reconcile_clear)
      ? [...new Set(snapshot._pending_reconcile_clear.filter((value): value is string => typeof value === 'string' && Boolean(value.trim())))]
      : []
    if (!pending.length) return false
    const stillMarked = pendingReconcileSessions(snapshot)
    const ready = pending.filter(sessionId => !stillMarked.has(sessionId) && !snapshot._pending_memory?.[sessionId])
    if (!ready.length) return false
    const others = ready.filter(sessionId => sessionId !== currentSessionId)
    const includeCurrent = !skipCurrent && ready.includes(currentSessionId)
    if (!others.length && !includeCurrent) return false
    const extractions = object(snapshot.session_extractions)
    const cleared: string[] = []
    let anyFailed = false
    const clearWhenReady = async (sessionId: string) => {
      await assertContextActive(context)
      try {
        const metrics = resumeOverall(object(extractions[sessionId]))
        if (metrics.avg_score !== undefined || metrics.dimension_scores) {
          // Resume metrics are written by the interview service after the profile is committed.
          const session = await this.deps.sessions.get(sessionId, userId)
          if (session?.mode === 'resume' && !hasSavedResumeOverall(session.overall, metrics)) return
          await assertContextActive(context)
        }
        await this.deps.sessions.updateMeta(sessionId, userId, { profile_extract_failed: false })
        cleared.push(sessionId)
      } catch {
        await assertContextActive(context)
        anyFailed = true
      }
    }
    for (const sessionId of others) await clearWhenReady(sessionId)
    if (includeCurrent && !anyFailed) await clearWhenReady(currentSessionId)
    if (cleared.length) {
      const clearedSet = new Set(cleared)
      await this.updateProfile(userId, async (profile) => {
        await assertContextActive(context)
        const remaining = (profile._pending_reconcile_clear || []).filter(sessionId => !clearedSet.has(sessionId))
        if (remaining.length) profile._pending_reconcile_clear = remaining
        else delete profile._pending_reconcile_clear
        const extractions = object(profile.session_extractions)
        for (const sessionId of cleared) {
          if (Object.hasOwn(extractions, sessionId)) {
            const cached = extractions[sessionId]
            delete extractions[sessionId]
            extractions[sessionId] = cached
          }
        }
        trimExtractions(profile)
      })
    }
    return anyFailed
  }

  private async reconcile(userId: string, currentSession: InterviewSession, context: RequestContext, deferCurrentClear = false): Promise<{ failed: boolean }> {
    const currentSessionId = currentSession.session_id
    const includeCurrentInPendingClear = deferCurrentClear || typeof this.deps.sessions?.updateMeta === 'function'
    const roleOf = (saved: InterviewSession): string =>
      (saved.mode === 'resume' ? text(saved.meta.target_role) : '') || text(saved.meta.position)
    let reconcileFailed = false
    for (let attempt = 0; attempt < MAX_RECONCILE_ATTEMPTS; attempt += 1) {
      await assertContextActive(context)
      const snapshot = await this.profile(userId)
      const plan = collectReconcileSnapshot(snapshot)
      if (!plan.hasMarkedWeak && !plan.hasMarkedStrong) break

      let topics: TopicMap = {}
      if (typeof this.deps.knowledgeStore?.loadTopics === 'function') {
        try { topics = (await this.deps.knowledgeStore.loadTopics(userId)) || {} }
        catch {
          await assertContextActive(context)
          reconcileFailed = true
          break
        }
      }
      const sessionRoles = new Map<string, SessionRoleResolution>()
      let roleLookupFailed = false
      if (plan.hasMarkedWeak && plan.hasPredictions) {
        for (const sessionId of plan.markedWeakSessions) {
          await assertContextActive(context)
          if (typeof this.deps.sessions?.get !== 'function') {
            sessionRoles.set(
              sessionId,
              sessionId === currentSessionId ? { status: 'known', role: roleOf(currentSession) } : { status: 'unknown' },
            )
            continue
          }
          try {
            const saved = await this.deps.sessions.get(sessionId, userId)
            if (saved) sessionRoles.set(sessionId, { status: 'known', role: roleOf(saved) })
            else if (sessionId === currentSessionId) sessionRoles.set(sessionId, { status: 'known', role: roleOf(currentSession) })
            else sessionRoles.set(sessionId, { status: 'unknown' })
          } catch {
            await assertContextActive(context)
            roleLookupFailed = true
            break
          }
        }
      }
      if (roleLookupFailed) {
        reconcileFailed = true
        break
      }
      const { vectors, failed } = await this.vectorsFor(userId, plan.texts, 'profile-reconcile', context)
      if (failed) {
        reconcileFailed = true
        break
      }

      try {
        await this.updateProfile(userId, async (profile, now) => {
          await assertContextActive(context)
          const live = collectReconcileSnapshot(profile)
          if (!live.hasMarkedWeak && !live.hasMarkedStrong) return
          if (live.texts.some(value => !vectors.has(value))) throw new StaleReconcileSnapshot()
          if (live.hasMarkedWeak && live.hasPredictions && live.markedWeakSessions.some(sid => !sessionRoles.has(sid))) {
            throw new StaleReconcileSnapshot()
          }
          reconcileProfile(profile, { vectors, topics, sessionRoles, currentSessionId, includeCurrentInPendingClear, now })
          trimExtractions(profile)
          profile.updated_at = now
        })
        reconcileFailed = false
        break
      } catch (error) {
        if (error instanceof StaleReconcileSnapshot) {
          if (attempt === MAX_RECONCILE_ATTEMPTS - 1) reconcileFailed = true
          continue
        }
        throw error
      }
    }
    const clearFailed = await this.flushPendingReconcileClear(userId, currentSessionId, reconcileFailed || deferCurrentClear, context)
    return { failed: reconcileFailed || clearFailed }
  }

  async get(context: RequestContext): Promise<CandidateProfile> {
    const userId = id(context)
    const profile = await this.profile(userId)
    // This is a response projection. Keep the stored prediction available for
    // renewal and archive synchronization until the next write.
    const weakPoints = profile.weak_points.map(point => ({ ...point }))
    archiveExpiredPredictions(weakPoints, new Date().toISOString())
    const { _pending_memory: _, _pending_reconcile_clear: _reconcileClear, _linked_score_sessions: _scored, ...publicProfile } = profile
    return { ...publicProfile, weak_points: weakPoints, due_reviews: this.dueWeakPoints(weakPoints).map((point) => ({ point: point.point, topic: point.topic, next_review: object(point.sr).next_review })) }
  }

  async targetRole(userId: string): Promise<string> { return (await this.profile(userId)).target_role || '' }
  async updateTargetRole(userId: string, role: string): Promise<void> {
    const value = role.trim(); if (!value) return
    await this.updateProfile(userId, (profile) => { profile.target_role = value })
  }

  async addPredictedWeakPoints(input: { userId: string; topic: string; points: string[]; context?: RequestContext }): Promise<void> {
    await this.updateProfile(input.userId, async (profile, now) => {
      if (input.context) await assertContextActive(input.context)
      const observed = new Set(profile.weak_points.filter(point => isObservedWeakPoint(point) && !point.archived).map(point => normalizePredictionText(point.point)))
      const predictions = new Map(profile.weak_points.filter(point => point.source === 'predicted').map(point => [predictionKey(point.topic, point.point), point]))
      for (const raw of input.points) {
        const point = raw.trim()
        const identity = normalizePredictionText(point)
        if (!identity || observed.has(identity)) continue
        const key = predictionKey(input.topic, point)
        const existing = predictions.get(key)
        if (existing?.archived_reason === PREDICTION_DISPROVED) continue
        if (existing) {
          if (existing.archived) unarchive(existing, now)
          existing.last_seen = now
        } else {
          const prediction = { point, topic: input.topic.trim(), source: 'predicted', first_seen: now, last_seen: now, times_seen: 1, improved: false, archived: false }
          predictions.set(key, prediction)
          profile.weak_points.push(prediction)
        }
      }
    })
  }

  async summary(userId: string, topic?: string, memoryQuery?: string, options?: ProfileSummaryOptions): Promise<string> {
    const profile = await this.profile(userId)
    const parts: string[] = []
    const label = (point: { point: string }) => text(point.point).slice(0, 180)
    const weak = profile.weak_points.filter(point => isActiveObservedWeakPoint(point) && label(point) && (!topic || point.topic === topic)).sort((a, b) => salience(b) - salience(a)).slice(0, topic ? 10 : 6)
    if (weak.length) parts.push(`已知知识薄弱点：${weak.map(label).join('、')}`)
    if (!topic && !options?.evidenceOnly && options?.includePredictions !== false) {
      const now = Date.now()
      const role = predictionRole(options?.predictionRole)
      const predicted = profile.weak_points.filter(point => isActivePrediction(point, now)
        && (options?.predictionRole === undefined || (role && predictionKey(role, '') === predictionKey(point.topic, ''))))
        .sort((a, b) => salience(b) - salience(a)).slice(0, 3)
      if (predicted.length) parts.push(`待验证（JD 预测）\n以下为尚未证实的岗位假设。\n${predicted.map(point => `- ${text(point.topic).slice(0, 80) || '未标注岗位'}：${label(point)}`).join('\n')}`)
    }
    const consolidated = profile.weak_points.filter(point => point.source === 'consolidated' && !point.improved && !point.archived && !wasLastFeedbackRefuted(point) && label(point)).sort((a, b) => Number(b.confidence || 0.7) - Number(a.confidence || 0.7)).slice(0, 3)
    if (consolidated.length) parts.push(`跨会话规律：\n${consolidated.map(point => `- ${label(point)}`).join('\n')}`)
    const strong = profile.strong_points.filter(label).sort((a, b) => String(b.first_seen || '').localeCompare(String(a.first_seen || ''))).slice(0, 5)
    if (strong.length) parts.push(`知识强项：${strong.map(label).join('、')}`)
    const behaviors = Object.entries(profile.behavior_signals).filter(([, value]) => !value.improved && (value.polarity || 'negative') === 'negative' && text(value.description)).sort(([, left], [, right]) => salience(right as WeakPoint) - salience(left as WeakPoint)).slice(0, 6)
    if (behaviors.length) parts.push(`行为模式短板：\n${behaviors.map(([key, value]) => `- ${key.slice(0, 80)}: ${text(value.description).slice(0, 180)}`).join('\n')}`)
    if (options?.evidenceOnly) return parts.join('\n')
    if (profile.stats.total_sessions) parts.push(`已完成 ${profile.stats.total_sessions} 次模拟面试`)
    if (topic) {
      const mastery = profile.topic_mastery[topic]
      if (mastery) parts.push(`${topic} 掌握度：${mastery.score ?? Number(mastery.level || 0) * 20}/100 — ${text(mastery.notes).slice(0, 400)}`)
      const due = this.dueWeakPoints(profile.weak_points, topic).slice(0, 5)
      if (due.length) parts.push(`本轮到期复习：${due.map(label).join('、')}`)
      const query = [
        `检索有助于本轮专项训练的历史表现。训练主题：${topic}`,
        memoryQuery?.trim().slice(0, 1500),
        due.length ? `优先复习：${due.map((point) => point.point).join('、').slice(0, 400)}` : '',
        weak.length ? `当前薄弱点：${weak.map((point) => point.point).join('、').slice(0, 400)}` : '',
      ].filter(Boolean).join('\n')
      const insights = await this.semanticHistory(userId, topic, query, 3, options?.context)
      if (insights.length) {
        const history = insights.map(item => {
          const date = item.createdAt ? ` · ${item.createdAt.slice(0, 10)}` : ''
          const content = item.chunkType === 'insight' ? boundedInsight(item.content, MEMORY_ITEM_CHARS) : item.content.slice(0, MEMORY_ITEM_CHARS)
          return `- [${item.topic || '未分类'}${date}] ${content}`
        }).join('\n').slice(0, MEMORY_CONTEXT_CHARS)
        parts.push(`历史语义洞察（历史表现，以当前画像的改善和纠正状态为准）：\n${history}`)
      }
    }
    return parts.join('\n') || '新用户，暂无历史数据'
  }

  async inferTargetRole(context: RequestContext) {
    const resume = await this.deps.resume.text(context)
    if (!resume) throw new AppError('请先上传简历', 400)
    const role = (await this.deps.ai.complete(context, [{ role: 'system', content: '你是岗位推断引擎。只返回岗位名称，不要其他内容。' }, { role: 'user', content: fill(INFER_ROLE_PROMPT, { resume }) }])).trim().replace(/^["「]|["」]$/g, '').trim()
    if (!role) throw new AppError('推断失败，请手动填写', 500)
    return { target_role: role }
  }

  async viewed(context: RequestContext): Promise<ProfileViewMarker> {
    return this.updateProfile(id(context), (profile, now) => {
      const marker = { at: now, total_sessions: Number(profile.stats?.total_sessions || 0), topic_scores: Object.fromEntries(Object.entries(profile.topic_mastery || {}).map(([topic, mastery]) => [topic, Number(mastery.score ?? Number(mastery.level || 0) * 20)])) }
      profile.view_marker = marker
      return marker
    })
  }

  async feedback(context: RequestContext, point: string, verdict: string): Promise<WeakPoint> {
    if (!point.trim() || !['accurate', 'inaccurate', 'acknowledged'].includes(verdict)) throw new AppError('需要 point 和 verdict (accurate|inaccurate|acknowledged)', 400)
    const updated = await this.updateProfile(id(context), (profile, now) => {
      const target = profile.weak_points.find((item) => item.source === 'consolidated' && item.point === point && !item.archived)
      if (!target) return undefined
      target.user_acknowledged = true
      const confidence = Number(target.confidence || 0.7)
      const history = Array.isArray(target.history) ? target.history : []
      target.history = history
      if (verdict === 'accurate') { target.confidence = Math.round(Math.min(1, confidence + 0.1) * 100) / 100; history.push({ date: now, event: 'user_confirmed' }) }
      if (verdict === 'inaccurate') {
        target.confidence = Math.round(Math.max(0, confidence - 0.3) * 100) / 100
        history.push({ date: now, event: 'user_refuted' })
        if (target.confidence < 0.5) {
          Object.assign(target, { archived: true, archived_at: now, archived_reason: 'user_refuted' })
          restoreSupportingPoints(profile.weak_points, target, now)
        }
      }
      return { ...target }
    })
    if (!updated) throw new AppError('未找到该规律', 404)
    return updated
  }

  async dueReviews(context: RequestContext, topic?: string): Promise<WeakPoint[]> {
    return this.dueWeakPoints((await this.profile(id(context))).weak_points, topic)
  }

  private dueWeakPoints(points: WeakPoint[], topic?: string): WeakPoint[] {
    const today = new Date().toISOString().slice(0, 10)
    return points.filter((point) => isActiveObservedWeakPoint(point) && (!topic || point.topic === topic) && String(object(point.sr).next_review || '2000-01-01') <= today).sort((a, b) => Number(object(a.sr).ease_factor || 2.5) - Number(object(b.sr).ease_factor || 2.5))
  }

  async topicHistory(context: RequestContext, topic: string) { return this.deps.sessions.reviewedByTopic(id(context), topic) }

  async retrospective(context: RequestContext, topic: string) {
    const userId = id(context)
    if (!(await this.deps.sessions.reviewedByTopic(userId, topic)).length) throw new AppError('该领域暂无训练记录', 400)
    const taskId = `retro_${topic}_${userId.slice(0, 8)}`
    const existing = await this.deps.tasks.get(taskId, userId)
    if (!existing || !['pending', 'running'].includes(existing.status)) await this.deps.tasks.enqueue({ taskId, userId, type: 'retrospective', payload: { topic } })
    return { task_id: taskId, status: 'pending' as const }
  }

  async runRetrospectiveTask(task: TaskRecord): Promise<RetrospectiveResult> {
    const topic = String(task.payload.topic || '')
    const sessions = await this.deps.sessions.reviewedByTopic(task.user_id, topic)
    if (!sessions.length) throw new Error('该领域暂无训练记录')
    const profile = await this.profile(task.user_id)
    const topics = await this.deps.knowledgeStore.loadTopics(task.user_id)
    const topicName = topics[topic]?.name || topic
    const history = sessions.map((session) => `### ${session.created_at.slice(0, 10)}\n${session.review || ''}\n评分：${JSON.stringify(session.scores)}`).join('\n\n')
    const mastery = profile.topic_mastery[topic] || {}
    const context: RequestContext = { requestId: `task:${task.task_id}`, userId: task.user_id, signal: task.signal || new AbortController().signal }
    const retrospective = (await this.deps.ai.complete(context, [{ role: 'system', content: '你是面试教练。用 Markdown 生成回顾报告。' }, { role: 'user', content: fill(RETROSPECTIVE_PROMPT, { topic_name: topicName, mastery: `${mastery.score ?? Number(mastery.level || 0) * 20}/100 — ${mastery.notes || ''}`, history }) }])).trim()
    if (context.signal.aborted) throw context.signal.reason || new Error('Task lease was lost')
    const at = new Date().toISOString()
    await this.updateProfile(task.user_id, (value) => { (value.topic_mastery[topic] ||= {}).retrospective = retrospective; value.topic_mastery[topic]!.retrospective_at = at })
    return { topic, topic_name: topicName, retrospective, retrospective_at: at, session_count: sessions.length }
  }

  private async consolidate(userId: string, now: string, context: RequestContext): Promise<void> {
    const profile = await this.profile(userId)
    const active = profile.weak_points.filter(isActiveObservedWeakPoint)
    if (active.length < CONSOLIDATION_MIN_ACTIVE || new Set(active.map((point) => point.topic).filter(Boolean)).size < 2) return
    const last = Date.parse(profile.last_consolidation_at || '')
    if (Number.isFinite(last) && Date.now() - last < CONSOLIDATION_COOLDOWN_MS) return
    const formatted = active.map((point, index) => `[${index}] ${point.point} (领域: ${point.topic || '未知'}, 观察 ${point.times_seen || 1} 次)`).join('\n')
    let patterns: Array<Record<string, unknown>>
    try {
      const parsed = parseJsonResponse(await this.deps.ai.complete(this.context(userId, 'consolidation', context), [
        { role: 'system', content: '你是模式识别引擎。只返回 JSON。' },
        { role: 'user', content: fill(CONSOLIDATION_PROMPT, { weak_points: formatted }) },
      ], STRUCTURED_CHAT_OPTIONS))
      patterns = validateConsolidation(parsed, active)
    } catch { await assertContextActive(context); return }

    await this.updateProfile(userId, async (current) => {
      await assertContextActive(context)
      prepare(current)
      const inside = current.weak_points.filter(isActiveObservedWeakPoint)
      for (const raw of patterns) {
        const pattern = object(raw); const statement = text(pattern.statement)
        const indexes = Array.isArray(pattern.supporting_wp_indices) ? [...new Set(pattern.supporting_wp_indices.filter((value): value is number => Number.isInteger(value) && value >= 0))] : []
        if (!statement || statement.length > 80 || indexes.length < 2 || indexes.some((index) => index >= inside.length)) continue
        if (indexes.some((index) => inside[index]?.point !== active[index]?.point)) continue
        const supporting = indexes.map((index) => inside[index]!)
        if (new Set(supporting.map((point) => point.topic).filter(Boolean)).size < 2) continue
        const consolidates = supporting.map(point => point.point)
        const support = new Set(consolidates)
        if (current.weak_points.some(point => matchesExistingPattern(point, statement, support))) continue
        const confidence = Math.min(1, Math.max(0, number(pattern.confidence) ?? 0.7))
        const consolidated: WeakPoint = {
          point: statement, topic: text(pattern.topic) || 'cross_cutting', source: 'consolidated', first_seen: now, last_seen: now,
          times_seen: supporting.reduce((sum, point) => sum + Number(point.times_seen || 1), 0), improved: false, archived: false,
          consolidates, confidence, user_acknowledged: false,
        }
        current.weak_points.push(consolidated)
        for (const point of supporting) {
          point.archived = true; point.archived_at = now; point.archived_reason = 'superseded_by_consolidation'
          history(point).push({ date: now, event: 'archived', reason: CONSOLIDATION_ARCHIVE_PREFIX + statement })
        }
      }
      current.last_consolidation_at = now
    })
  }

  async afterReview(input: { userId: string; session: InterviewSession; context?: RequestContext; deferCurrentClear?: boolean }): Promise<AfterReviewResult> {
    const context = this.context(input.userId, input.session.session_id, input.context)
    const deferCurrentClear = Boolean(input.deferCurrentClear)
    await assertContextActive(context)
    const before = await this.profile(input.userId)
    const cached = object(object(before.session_extractions)[input.session.session_id])
    if (Object.hasOwn(object(before.session_extractions), input.session.session_id)) {
      const reconciled = await this.reconcile(input.userId, input.session, context, deferCurrentClear)
      const current = await this.profile(input.userId)
      const hadPendingMemory = Boolean(current._pending_memory?.[input.session.session_id])
      await this.projectSessionMemory(input.userId, input.session.session_id, current._pending_memory?.[input.session.session_id], context, deferCurrentClear)
      const postClearFailed = hadPendingMemory ? await this.flushPendingReconcileClear(input.userId, input.session.session_id, reconciled.failed || deferCurrentClear, context) : false
      const latest = await this.profile(input.userId)
      const needsRetry = reconciled.failed
        || postClearFailed
        || pendingReconcileSessions(latest).has(input.session.session_id)
        || Boolean(latest._pending_memory?.[input.session.session_id])
        || (!deferCurrentClear && pendingClearSessions(latest).has(input.session.session_id))
      return { extraction: object(object(latest.session_extractions)[input.session.session_id] ?? cached), needsRetry }
    }
    const transcript = input.session.transcript.map((message) => `${message.role === 'user' ? '候选人' : '面试官'}: ${message.content}`).join('\n')
    let extraction: Record<string, unknown> | undefined
    for (let attempt = 0; attempt < 2 && !extraction; attempt += 1) {
      try {
        const parsed = parseJsonResponse(await this.deps.ai.complete(context, [{ role: 'system', content: '你是面试分析引擎。只返回 JSON。' }, { role: 'user', content: fill(EXTRACT_PROMPT, { mode: input.session.mode, topic: input.session.topic || '综合', transcript, scores: JSON.stringify(input.session.scores), existing_behavior_signals: behaviorSummary(before), review: input.session.review || '' }) }], STRUCTURED_CHAT_OPTIONS))
        extraction = validateProfileExtraction(parsed)
      }
      catch { await assertContextActive(context) /* retry once unless cancelled */ }
    }
    await assertContextActive(context)
    if (!extraction) throw new Error('画像提取失败')
    const weak = (Array.isArray(extraction.weak_points) ? extraction.weak_points : []).map(object).filter((item) => text(item.point))
    const strong = (Array.isArray(extraction.strong_points) ? extraction.strong_points : []).map(object).filter((item) => text(item.point))
    const observations = scoredObservations(input.session)
    const embeddingTexts = [
      ...before.weak_points.map((point) => point.point), ...before.strong_points.map((point) => point.point),
      ...weak.map((item) => text(item.point)), ...strong.map((item) => text(item.point)), ...observations.map((item) => item.text),
    ]
    const { vectors, failed: embeddingFailed } = await this.vectorsFor(input.userId, embeddingTexts, 'profile-update', context)
    const overallScore = number(object(input.session.overall).avg_score) ?? number(extraction.avg_score) ?? roundedAverage(input.session.scores.map((score) => number(score.score)).filter((score): score is number => score !== undefined)) ?? 5
    const fixedTopic = input.session.topic
    let topics: TopicMap = {}
    if (!fixedTopic || before.weak_points.some(point => point.topic && point.topic !== fixedTopic)) {
      // A missing catalogue still permits exact stored topic labels.
      try { topics = await this.deps.knowledgeStore.loadTopics(input.userId) }
      catch { await assertContextActive(context) }
    }
    const owners = topicOwners(topics)

    // An ambiguous observation (null) cannot establish a new weakness.
    // An unmatched observation (undefined) can.
    function matchPoint(query: string, hints: string[], candidates: ReviewCandidate[], threshold: number): WeakPoint | null | undefined {
      const storedTopic = (entry: ReviewCandidate) => owners.get(text(entry.target.topic)) ?? text(entry.target.topic)
      const labels = hints.filter(hint => hint && hint !== '综合')
      const knownTopics = new Set(labels.map(label => owners.get(label)).filter(Boolean))
      if (!fixedTopic && knownTopics.size > 1) return null
      const [knownTopic] = knownTopics
      const scoped = !fixedTopic && knownTopic ? candidates.filter(entry => storedTopic(entry) === knownTopic) : candidates
      const index = bestTextMatch(query, scoped.map(entry => entry.text), vectors, threshold)
      if (index === undefined) return undefined
      const match = scoped[index]!
      if (!fixedTopic && !knownTopic) {
        const name = normalizePointText(match.text)
        const point = normalizePointText(match.target.point)
        const exact = normalizePointText(query) === name
        const sameName = scoped.filter(entry => normalizePointText(entry.text) === name || (!exact && normalizePointText(entry.target.point) === point))
        if (sameName.some(entry => storedTopic(entry) !== storedTopic(match))) {
          // An unregistered label can break a tie between these names. An
          // unrelated point with that label cannot restrict the whole search.
          const direct = sameName.filter(entry => labels.some(label => !owners.has(label) && entry.target.topic === label))
          return new Set(direct.map(storedTopic)).size === 1 ? direct[0]!.target : null
        }
      }
      return match.target
    }

    const applied = await this.updateProfile(input.userId, async (profile, now) => {
      await assertContextActive(context)
      // The initial load happens before LLM/embedding I/O; recheck under the repository lock.
      const existing = object(object(profile.session_extractions)[input.session.session_id])
      if (Object.hasOwn(object(profile.session_extractions), input.session.session_id)) {
        return {
          extraction: existing,
          pending: profile._pending_memory?.[input.session.session_id],
          cacheHit: true,
          needsReconcile: pendingReconcileSessions(profile).has(input.session.session_id),
        }
      }
      prepare(profile)
      let needsReconcile = false
      const evidenceDate = reviewEvidenceDate(input.session, now)
      const scoredSessions = linkedScoreSessions(profile)
      if (observations.length) scoredSessions.add(input.session.session_id)
      if (scoredSessions.size) profile._linked_score_sessions = [...scoredSessions]
      const evidence = new Map<WeakPoint, ReviewEvidence>()
      function evidenceFor(point: WeakPoint): ReviewEvidence {
        const current = evidence.get(point) ?? {}
        evidence.set(point, current)
        return current
      }
      const knowledgePoints = () => profile.weak_points.filter(point => isObservedWeakPoint(point) && (!fixedTopic || point.topic === fixedTopic || owners.get(text(point.topic)) === fixedTopic))
      const resumeRole = input.session.mode === 'resume' ? text(input.session.meta.target_role) : ''
      const role = resumeRole || text(input.session.meta.position)
      // Promotion changes the stored topic. Keep the original names and role
      // groups for the entire review, including repeated extractions and scores.
      const predictions = profile.weak_points.filter(point => point.source === 'predicted' && point.axis !== 'performance').map(storedName)
      const predictionGroups = role && role !== '综合' ? [
        predictions.filter(({ target }) => predictionKey(target.topic, '') === predictionKey(role, '')),
        predictions.filter(({ target }) => !text(target.topic) || text(target.topic) === '综合'),
      ] : [predictions]
      const confirmedPredictions = new Map<WeakPoint, WeakPoint>()
      function confirmedTarget(prediction: WeakPoint | undefined, hints: string[]): WeakPoint | undefined {
        const target = prediction && confirmedPredictions.get(prediction)
        if (!target || fixedTopic) return target
        const domain = owners.get(text(target.topic))
        return domain && hints.some(hint => owners.has(hint) && owners.get(hint) !== domain) ? undefined : target
      }
      function matchPrediction(query: string, threshold: number): ReviewCandidate | undefined {
        const identity = normalizePredictionText(query)
        for (const group of predictionGroups) {
          const exact = group.filter(candidate => normalizePredictionText(candidate.text) === identity)
          if (exact.length) return exact.length === 1 ? exact[0] : undefined
          const [best, next] = group.map(candidate => ({ candidate, similarity: cosineSimilarity(vectors.get(text(query)), vectors.get(text(candidate.text))) }))
            .filter(match => match.similarity >= threshold)
            .sort((left, right) => right.similarity - left.similarity)
          if (best) return !next || best.similarity - next.similarity > 1e-6 ? best.candidate : undefined
        }
      }
      const extractedNames: ReviewCandidate[] = []
      const promoted = new Set<WeakPoint>()
      for (const item of weak) {
        const point = text(item.point)
        const extractedTopic = text(item.topic)
        const topic = fixedTopic || owners.get(extractedTopic) || extractedTopic
        let target = matchPoint(point, [extractedTopic], knowledgePoints().map(storedName), WEAK_POINT_SIMILARITY)
        if (target === null) continue
        const match = matchPrediction(point, WEAK_POINT_SIMILARITY)
        target ??= confirmedTarget(match?.target, [extractedTopic])
        if (match && !confirmedPredictions.has(match.target)) {
          const prediction = match.target
          if (!target) {
            target = prediction
            promoted.add(target)
          }
          confirmPrediction(target, prediction, topic, now)
          confirmedPredictions.set(prediction, target)
          extractedNames.push({ text: match.text, target })
          if (target !== prediction) profile.weak_points = profile.weak_points.filter(item => item !== prediction)
        }
        if (!target) {
          target = { ...item, point, topic, source: 'observed', first_seen: evidenceDate, times_seen: 0, improved: false, sr: {}, history: [] }
          delete target.needs_reconcile
          if (embeddingFailed && isObservedWeakPoint(target)) {
            target.needs_reconcile = [input.session.session_id]
            needsReconcile = true
          }
          profile.weak_points.push(target)
        }
        evidenceFor(target).extracted = { evidence: point, score: number(item.score) ?? overallScore }
        extractedNames.push({ text: point, target })
      }

      // Score the stored name and each name used for it in this extraction.
      // This also links a legacy topic label to its questions for this review.
      const candidates = knowledgePoints()
      const scoreTargets = new Set([...candidates, ...evidence.keys()])
      const scoreCandidates = [...scoreTargets].map(storedName).concat(extractedNames)
      const predictionScores = new Map<WeakPoint, ScoredObservation>()
      for (const observation of observations) {
        const prediction = matchPrediction(observation.text, REVIEW_SIMILARITY)?.target
        let target = matchPoint(observation.text, observation.domains, scoreCandidates, REVIEW_SIMILARITY)
        if (target === undefined) target = confirmedTarget(prediction, observation.domains)
        if (target) {
          const current = evidenceFor(target)
          current.scored = decisiveScore(current.scored, observation)
        }
        // An older profile can still hold a separate job prediction for the same observed fact.
        if (prediction && !confirmedPredictions.has(prediction)) {
          predictionScores.set(prediction, decisiveScore(predictionScores.get(prediction), observation))
        }
      }

      const unscoredCandidates = scoredSessions.has(input.session.session_id) ? [] : candidates.filter(point => !point.archived).map(storedName)
      for (const item of strong) {
        const point = text(item.point); const topic = text(item.topic) || input.session.topic || ''
        const target = matchPoint(point, [topic], unscoredCandidates, REVIEW_SIMILARITY)
        if (target) evidenceFor(target).strength = point
        const strongMatch = bestTextMatch(point, profile.strong_points.map((value) => value.point), vectors, STRONG_POINT_SIMILARITY)
        if (strongMatch === undefined) {
          const created: Record<string, unknown> & { point: string } = { ...item, point, topic, first_seen: now }
          delete created.needs_reconcile
          if (embeddingFailed && created.axis !== 'performance' && created.source !== 'consolidated') {
            created.needs_reconcile = [input.session.session_id]
            needsReconcile = true
          }
          profile.strong_points.push(created)
        }
      }
      for (const [point, collected] of evidence) {
        applyReviewEvidence(point, collected, input.session.session_id, evidenceDate, now, scoredSessions)
        if (promoted.has(point)) point.first_seen = point.last_seen = now
      }
      for (const [point, score] of predictionScores) applyPredictionScore(point, score, input.session.session_id, evidenceDate, now)

      applyBehaviorOps(profile, Array.isArray(extraction!.behavior_signals) ? extraction!.behavior_signals : [], input.session.session_id, now)
      updateMastery(profile, input.session, extraction!, now)
      updateStats(profile, input.session, extraction!, now)
      const extractions = object(profile.session_extractions)
      extractions[input.session.session_id] = extraction!
      profile.session_extractions = extractions
      const pending = sessionMemory(extraction!, input.session, now)
      profile._pending_memory ||= {}
      profile._pending_memory[input.session.session_id] = pending
      trimExtractions(profile)
      profile.updated_at = now
      return { extraction: extraction!, pending, appliedAt: now, cacheHit: false, needsReconcile }
    })

    await this.projectSessionMemory(input.userId, input.session.session_id, applied.pending, context, deferCurrentClear)
    if (applied.appliedAt && !applied.needsReconcile) await this.consolidate(input.userId, applied.appliedAt, context)
    const latest = applied.needsReconcile || applied.cacheHit ? await this.profile(input.userId) : undefined
    const needsRetry = latest
      ? pendingReconcileSessions(latest).has(input.session.session_id)
        || Boolean(latest._pending_memory?.[input.session.session_id])
        || (!deferCurrentClear && pendingClearSessions(latest).has(input.session.session_id))
      : false
    return { extraction: applied.extraction, needsRetry }
  }
}
