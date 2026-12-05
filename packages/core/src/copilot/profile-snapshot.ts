import { isRecord } from '../kernel/structured-output.ts'
import type { WeakPoint } from '../profile/model.ts'
import { isActiveObservedWeakPoint } from '../profile/predicted-weak-points.ts'

export function copilotProfileSnapshot(value: unknown) {
  const profile = isRecord(value) ? value : {}
  const points: WeakPoint[] = Array.isArray(profile.weak_points) ? profile.weak_points : []
  return {
    ...profile,
    weak_points: points.filter(point => point && typeof point.point === 'string' && isActiveObservedWeakPoint(point)),
  }
}
