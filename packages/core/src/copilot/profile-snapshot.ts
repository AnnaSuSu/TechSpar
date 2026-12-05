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

// Legacy reports used every profile entry to generate advice. Once any input
// is excluded, the saved prose cannot be attributed to observed weaknesses.
export function prepSnapshotForRead(snapshot: Record<string, unknown>): Record<string, unknown> {
  const raw = isRecord(snapshot.profile) ? snapshot.profile : {}
  const profile = copilotProfileSnapshot(raw)
  if (Array.isArray(raw.weak_points) && raw.weak_points.length === profile.weak_points.length) return { ...snapshot, profile }

  const tree = isRecord(snapshot.question_strategy_tree) ? snapshot.question_strategy_tree : {}
  const nodes = isRecord(tree.nodes) ? tree.nodes : {}
  const riskMap = Array.isArray(snapshot.risk_map) ? snapshot.risk_map.filter(isRecord) : []
  const hints = Array.isArray(snapshot.prep_hints) ? snapshot.prep_hints.filter(isRecord) : []
  return {
    ...snapshot,
    profile,
    risk_summary: '',
    risk_map: riskMap.map(item => ({
      node_id: item.node_id, risk_level: item.risk_level,
      reason: '这是本次岗位备面的关注点，实际掌握情况可通过作答确认。', avoidance_strategy: '',
    })),
    prep_hints: hints.map(hint => ({
      node_id: hint.node_id, must_know: [], safe_talking_points: [],
      redirect_suggestion: '可以先解释核心概念，再结合实际项目经验作答。',
    })),
    question_strategy_tree: {
      ...tree,
      nodes: Object.fromEntries(Object.entries(nodes).map(([id, node]) =>
        [id, isRecord(node) ? { ...node, recommended_points: [], trigger_condition: '' } : node])),
    },
  }
}
