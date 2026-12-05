import type { WeakPoint } from './model.ts'

const PREDICTION_TTL_MS = 30 * 86_400_000
export const PREDICTION_EXPIRED = 'predicted_expired'
export const PREDICTION_DISPROVED = 'predicted_disproved'
export const PREDICTION_CONFIRMED = 'prediction_confirmed'

export function normalizePointText(value: string): string {
  return value.toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
}

export function predictionKey(role: unknown, point: string): string {
  return `${String(role ?? '').trim().toLocaleLowerCase().replace(/\s+/g, ' ')}\0${normalizePointText(point)}`
}

export function isObservedWeakPoint(point: { source?: unknown; axis?: unknown }): boolean {
  return point.source !== 'predicted' && point.source !== 'consolidated' && point.axis !== 'performance'
}

export function isActiveObservedWeakPoint(point: WeakPoint): boolean {
  return isObservedWeakPoint(point) && !point.archived && !point.improved
}

export function predictionLastSeen(point: { last_seen?: unknown; first_seen?: unknown }): { date: string; time: number } | undefined {
  for (const date of [point.last_seen, point.first_seen]) {
    if (typeof date !== 'string') continue
    const time = Date.parse(date)
    if (Number.isFinite(time)) return { date, time }
  }
}

function predictionExpiry(point: WeakPoint): number {
  return (predictionLastSeen(point)?.time ?? NaN) + PREDICTION_TTL_MS
}

export function isActivePrediction(point: WeakPoint, now = Date.now()): boolean {
  return point.source === 'predicted' && point.axis !== 'performance' && !point.archived && !(predictionExpiry(point) <= now)
}

export function archiveExpiredPredictions(points: WeakPoint[], now: string): void {
  for (const point of points) {
    if (point.source !== 'predicted' || point.archived) continue
    const expires = predictionExpiry(point)
    if (expires <= Date.parse(now)) {
      Object.assign(point, { archived: true, archived_at: new Date(expires).toISOString(), archived_reason: PREDICTION_EXPIRED })
    }
  }
}

// Preserve legacy prediction evidence, while keeping it out of observed
// improvement and SM-2 after a promotion or a backup merge.
export function predictionHistory(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(entry => ({ ...entry, prediction_only: true })) : []
}
