import type { CandidateProfile, WeakPoint } from './model.ts'
import { isActivePrediction, isObservedWeakPoint } from './predicted-weak-points.ts'

const ITEM_TEXT_LIMIT = 180
const TOPIC_NAME_LIMIT = 80

function promptText(value: unknown, limit: number): string | undefined {
  return typeof value === 'string' ? value.slice(0, limit) : undefined
}

function promptPoint(point: { point: string; topic?: unknown; source?: unknown }) {
  return {
    point: promptText(point.point, ITEM_TEXT_LIMIT),
    topic: promptText(point.topic, TOPIC_NAME_LIMIT),
    source: point.source === 'predicted' ? 'predicted' : undefined,
  }
}

export function salience(point: WeakPoint): number {
  const seen = String(point.last_seen || point.first_seen || '')
  const age = seen ? Math.max(0, (Date.now() - new Date(seen).getTime()) / 86_400_000) : 0
  return (0.5 ** (age / 30)) * (1 + Math.min(Math.log2(Number(point.times_seen || 1)), 2))
}

export function wasLastFeedbackRefuted(point: WeakPoint): boolean {
  if (!Array.isArray(point.history)) return false
  let latestDate = ''
  let refuted = false
  for (const entry of point.history) {
    const event = entry?.event
    if (event !== 'user_confirmed' && event !== 'user_refuted') continue
    const date = typeof entry.date === 'string' ? entry.date : ''
    // An archive merge can append feedback older than the local history.
    if (date < latestDate) continue
    latestDate = date
    refuted = event === 'user_refuted'
  }
  return refuted
}

function masteryScore(entry: Record<string, unknown>): number | undefined {
  if (typeof entry.score === 'number') return entry.score
  return typeof entry.level === 'number' ? entry.level * 20 : undefined
}

export function agentProfileView(profile: CandidateProfile) {
  const active = profile.weak_points.filter(point => !point.archived && !point.improved)
  const weakPoints = active.filter(isObservedWeakPoint)
    .sort((left, right) => salience(right) - salience(left))
    .slice(0, 5)
  const now = Date.now()
  const predictions = profile.weak_points.filter(point => isActivePrediction(point, now))
    .sort((left, right) => salience(right) - salience(left))
    .slice(0, 2)
  const patterns = active.filter(point => point.source === 'consolidated' && !wasLastFeedbackRefuted(point))
    .sort((left, right) => (right.confidence || 0.7) - (left.confidence || 0.7))
    .slice(0, 3)
  const strengths = [...profile.strong_points]
    .sort((left, right) => String(right.first_seen || '').localeCompare(String(left.first_seen || '')))
    .slice(0, 5)
  const behaviors = Object.values(profile.behavior_signals)
    .filter(signal => !signal.improved && (signal.polarity || 'negative') === 'negative')
    .sort((left, right) => salience(right as WeakPoint) - salience(left as WeakPoint))
    .slice(0, 6)
  const mastery = Object.entries(profile.topic_mastery)
    .sort(([, left], [, right]) => String(right.last_assessed || '').localeCompare(String(left.last_assessed || '')))
    .slice(0, 24)

  const {
    total_sessions, resume_sessions, drill_sessions, job_prep_sessions,
    recording_sessions, copilot_sessions, avg_score,
  } = profile.stats
  return {
    target_role: promptText(profile.target_role, ITEM_TEXT_LIMIT),
    weak_points: weakPoints.map(promptPoint),
    ...(predictions.length && { predicted_weak_points: predictions.map(point => ({
      point: promptText(point.point, 100),
      topic: promptText(point.topic, 48),
    })) }),
    cross_session_patterns: patterns.map(point => promptText(point.point, ITEM_TEXT_LIMIT)),
    strong_points: strengths.map(promptPoint),
    negative_behavior_signals: behaviors.map(signal => promptText(signal.description, ITEM_TEXT_LIMIT)).filter(Boolean),
    topic_mastery: mastery.map(([topic, entry]) => ({
      topic: topic.slice(0, TOPIC_NAME_LIMIT),
      score: masteryScore(entry),
    })),
    stats: {
      total_sessions, resume_sessions, drill_sessions, job_prep_sessions,
      recording_sessions, copilot_sessions, avg_score,
    },
  }
}

export function agentDueReviewView(point: WeakPoint) {
  return { ...promptPoint(point), next_review: promptText(point.sr?.next_review, 10) }
}
