import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  AiService,
  CopilotPrepService,
  CopilotRealtimeService,
  CopilotSessionService,
  defaultProfile,
  ProfileService,
  type CandidateProfilePort,
  type ChatMessage,
  type CopilotDependencies,
  type CopilotServerEvent,
  type EmbeddingUseCases,
  type PersistentTaskDispatcher,
  type ProfileDependencies,
  type RequestContext,
  type TaskRecord,
  type TextGenerationUseCases,
} from '@techspar/core'
import { BunCopilotRepository } from '@techspar/db'
import { OpenAiChatDriverFactory } from '@techspar/providers'
import { dependencyStub, MemoryProfileRepository } from './contracts/real-service-harness.ts'
import { within } from './helpers/realtime-asr.ts'

const directories: string[] = []
async function databasePath(): Promise<string> { const directory = await mkdtemp(join(tmpdir(), 'techspar-copilot-')); directories.push(directory); return join(directory, 'techspar.db') }
afterEach(async () => { while (directories.length) await rm(directories.pop()!, { recursive: true, force: true }) })
const context: RequestContext = { requestId: 'copilot-test', userId: 'user-a', signal: new AbortController().signal }

class CopilotAi implements TextGenerationUseCases {
  async complete(_context: RequestContext, messages: readonly ChatMessage[]): Promise<string> {
    const prompt = messages.map((message) => message.content).join('\n')
    if (prompt.includes('面试情报分析师')) return JSON.stringify({ company_name: '示例', main_business: '软件服务', interviewer_mindset: '重视工程实践', how_to_reference: '引用项目结果', tech_stack: ['TypeScript'], interview_style: '结构化面试', culture_notes: '重视协作', common_focus_areas: ['并发'], sources: ['https://example.test'] })
    if (prompt.includes('JD 分析引擎')) return JSON.stringify({ role_title: '后端工程师', seniority: 'senior', required_skills: [{ skill: 'TypeScript', weight: 'core', jd_evidence: '负责 TypeScript 服务端架构' }], likely_question_dimensions: [{ dimension: '系统设计', skills: ['TypeScript'], estimated_proportion: 0.6 }], key_phrases: ['高并发'] })
    if (prompt.includes('匹配分析引擎')) return JSON.stringify({ overall_fit: 0.7, coach_brief: '突出服务端经验并补足并发案例', highlights: [{ point: '服务端经验', jd_link: '服务端架构' }], gaps: [{ point: '并发控制', risk: 'high', mitigation: '准备限流与队列案例' }], talking_points: ['说明高并发项目中的取舍'] })
    if (prompt.includes('面试策略引擎')) return JSON.stringify({ root_nodes: ['tech'], nodes: { tech: { id: 'tech', topic: 'TypeScript', sample_questions: ['解释事件循环'], intent: 'technical', depth: 0, risk_level: 'danger', children: [], recommended_points: ['先说调用栈'] } }, phase_order: ['technical'] })
    if (prompt.includes('风险评估引擎')) return JSON.stringify({ risk_summary: '并发是风险', risk_map: [{ node_id: 'tech', risk_level: 'danger', reason: '缺少系统设计证据', avoidance_strategy: '先确认边界' }], prep_hints: [{ node_id: 'tech', must_know: ['限流'], safe_talking_points: ['结合项目'], redirect_suggestion: '先讲可验证的项目实践' }] })
    return JSON.stringify({ phase: 'technical', strategy_tip: '保持结构化' })
  }
  async *stream(): AsyncIterable<string> { yield '先讲结论'; yield '，再给例子。' }
}

function dependencies(repository: BunCopilotRepository, tasks: PersistentTaskDispatcher, profileOverride?: CandidateProfilePort & { get?(context: RequestContext): Promise<Record<string, unknown>> }): CopilotDependencies {
  const profile = profileOverride || { async summary() { return '有后端经验' }, async targetRole() { return '' }, async updateTargetRole() {}, async get() { return { weak_points: [{ point: '并发控制' }] } } }
  const embeddings: EmbeddingUseCases = { async embed(_context, texts) { return texts.map(() => Float32Array.from([1, 0])) }, async signature() { return 'test' }, reset() {} }
  return {
    repository, tasks, ids: { next: () => 'prep-1' }, ai: new CopilotAi(), embeddings, profile,
    resume: { async status() { return { has_resume: false } }, async file() { throw new Error() }, async upload() { throw new Error() }, async delete() { throw new Error() }, async text() { return '做过订单服务' }, async parse() { throw new Error() }, async transcribe() { throw new Error() } },
    settings: { async loadProvider() { return { services: { dashscope_api_key: '', tavily_api_key: 'tv', oss_access_key_id: '', oss_access_key_secret: '', oss_bucket: '', oss_endpoint: '' } } }, async saveProvider() {}, async loadTraining() { return { num_questions: 10, divergence: 3 } }, async saveTraining() {}, async loadLastReindexAt() { return '' }, async saveLastReindexAt() {}, async loadSystem() { return undefined }, async saveSystem() {} },
    search: { async search() { return [{ title: '示例', content: '工程信息', url: 'https://example.test' }] } },
    asr: { create() { return { async start() {}, sendAudio() { return true }, async stop() {} } } },
  }
}

function queued(input: { taskId: string; userId: string; type: string; payload: Record<string, unknown> }): TaskRecord { return { task_id: input.taskId, user_id: input.userId, type: input.type, status: 'pending', payload: input.payload, result: null, error: null, attempts: 0, created_at: '', updated_at: '' } }

const snapshotWeakPoints = [
  ...Array.from({ length: 10 }, (_, i) => ({ point: `误报-预测${i}`, source: 'predicted' })),
  { point: '误报-已归档', archived: true }, { point: '误报-已改善', improved: true },
  { point: '误报-规律', source: 'consolidated' }, { point: '误报-表现', axis: 'performance' },
  { point: '已观察知识点', source: 'session' },
]

describe('Copilot preparation', () => {
  const node = (id: string, children: string[] = [], depth = 0) => ({ id, topic: '事件循环', sample_questions: ['解释事件循环'], intent: 'technical', depth, risk_level: 'danger', children, recommended_points: ['结合例子'] })
  const cases: Array<{ name: string; stage: string; patch: Record<string, unknown> }> = [
    { name: 'company fields', stage: '面试情报分析师', patch: { tech_stack: [4] } },
    { name: 'missing company', stage: '面试情报分析师', patch: { company_name: undefined } },
    { name: 'JD seniority', stage: 'JD 分析引擎', patch: { seniority: 'expert' } },
    { name: 'JD nested skills', stage: 'JD 分析引擎', patch: { required_skills: [{ skill: 'TypeScript', weight: 'required' }] } },
    { name: 'fit score', stage: '匹配分析引擎', patch: { overall_fit: 1.1 } },
    { name: 'missing fit fields', stage: '匹配分析引擎', patch: { highlights: undefined } },
    { name: 'unknown root', stage: '面试策略引擎', patch: { root_nodes: ['missing'] } },
    { name: 'duplicate roots', stage: '面试策略引擎', patch: { root_nodes: ['tech', 'tech'] } },
    { name: 'empty tree', stage: '面试策略引擎', patch: { root_nodes: [], nodes: {} } },
    { name: 'unknown child', stage: '面试策略引擎', patch: { nodes: { tech: node('tech', ['missing']) } } },
    { name: 'cycle', stage: '面试策略引擎', patch: { nodes: { tech: node('tech', ['child']), child: node('child', ['tech'], 1) } } },
    { name: 'mismatched ID', stage: '面试策略引擎', patch: { nodes: { tech: node('other') } } },
    { name: 'wrong depth', stage: '面试策略引擎', patch: { nodes: { tech: node('tech', [], 1) } } },
    { name: 'unreachable node', stage: '面试策略引擎', patch: { nodes: { tech: node('tech'), orphan: node('orphan') } } },
    { name: 'multiple parents', stage: '面试策略引擎', patch: { root_nodes: ['tech', 'other'], nodes: { tech: node('tech', ['child']), other: node('other', ['child']), child: node('child', [], 1) } } },
    { name: 'risk reference', stage: '风险评估引擎', patch: { risk_map: [{ node_id: 'missing', risk_level: 'danger', reason: '', avoidance_strategy: '' }] } },
    { name: 'hint reference', stage: '风险评估引擎', patch: { prep_hints: [{ node_id: 'missing', must_know: [], safe_talking_points: [], redirect_suggestion: '' }] } },
  ]
  for (const { name, stage, patch } of cases) test(`fails preparation on ${name} before completion or predicted profile writes`, async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    const complete = spyOn(repository, 'completePrep')
    const fail = spyOn(repository, 'failPrep')
    const dispatched: TaskRecord[] = []
    const tasks: PersistentTaskDispatcher = { async enqueue(input) { const value = queued(input); dispatched.push(value); return value }, async get() { return undefined } }
    const deps = dependencies(repository, tasks)
    let predicted = 0
    deps.profile.addPredictedWeakPoints = async () => { predicted++ }
    const baseAi = new CopilotAi()
    deps.ai.complete = async (context, messages) => {
      const original = await baseAi.complete(context, messages)
      return messages[0]?.content.includes(stage) ? JSON.stringify({ ...JSON.parse(original), ...patch }) : original
    }
    const service = new CopilotPrepService(deps)
    try {
      await service.start(context, { jd_text: 'TypeScript 后端开发', company: '示例' })
      await expect(service.runPrepTask(dispatched[0]!)).rejects.toThrow()
      expect(complete).not.toHaveBeenCalled()
      expect(fail).toHaveBeenCalledTimes(1)
      const prep = await repository.getPrep('prep-1', 'user-a')
      expect(prep?.status).toBe('error')
      expect(prep?.result).toBeFalsy()
      expect(predicted).toBe(0)
    } finally { complete.mockRestore(); fail.mockRestore(); repository.close() }
  })

  test('uses the validated local company and risk defaults when search and risk nodes are absent', async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    const dispatched: TaskRecord[] = []
    const deps = dependencies(repository, { async enqueue(input) { const value = queued(input); dispatched.push(value); return value }, async get() { return undefined } })
    const config = await deps.settings.loadProvider('user-a')
    deps.settings.loadProvider = async () => ({ ...config, services: { ...config.services!, tavily_api_key: '' } })
    const original = new CopilotAi()
    const calls: string[] = []
    deps.ai.complete = async (context, messages) => {
      calls.push(messages[0]?.content || '')
      if (messages[0]?.content.includes('面试策略引擎')) return JSON.stringify({ root_nodes: ['tech'], nodes: { tech: { ...node('tech'), risk_level: 'safe' } }, phase_order: ['technical'] })
      return original.complete(context, messages)
    }
    const service = new CopilotPrepService(deps)
    try {
      await service.start(context, { jd_text: 'TypeScript 后端开发', company: '示例公司' })
      await service.runPrepTask(dispatched[0]!)
      const result = (await repository.getPrep('prep-1', 'user-a'))?.result
      expect(result).toMatchObject({ risk_map: [], prep_hints: [], risk_summary: '' })
      expect(JSON.parse(result!.company_report as string)).toMatchObject({ company_name: '示例公司', tech_stack: [], sources: [] })
      expect(calls.some(call => call.includes('面试情报分析师') || call.includes('风险评估引擎'))).toBeFalse()
    } finally { repository.close() }
  })

  test('fails malformed JSON without persisting a fallback prep result', async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    const dispatched: TaskRecord[] = []
    const deps = dependencies(repository, { async enqueue(input) { const value = queued(input); dispatched.push(value); return value }, async get() { return undefined } })
    deps.ai.complete = async () => '{"broken":'
    const service = new CopilotPrepService(deps)
    try {
      await service.start(context, { jd_text: 'TypeScript 后端开发', company: '示例公司' })
      await expect(service.runPrepTask(dispatched[0]!)).rejects.toThrow()
      expect(await repository.getPrep('prep-1', 'user-a')).toMatchObject({ status: 'error', result: null })
    } finally { repository.close() }
  })

  test('persists the full JD, durable task, result, and predicted risk', async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    const dispatched: TaskRecord[] = []
    const tasks: PersistentTaskDispatcher = { async enqueue(input) { const value = queued(input); dispatched.push(value); return value }, async get() { return undefined } }
    const predicted: string[] = []
    const longSummary = '业务经验'.repeat(800) + '尾部画像证据'
    const profile = { async summary() { return longSummary }, async targetRole() { return '' }, async updateTargetRole() {}, async get() { return { weak_points: snapshotWeakPoints } }, async addPredictedWeakPoints(input: { points: string[] }) { predicted.push(...input.points) } }
    const deps = dependencies(repository, tasks, profile)
    const generation = spyOn(deps.ai, 'complete')
    const service = new CopilotPrepService(deps)
    const jd = '负责 TypeScript 服务端架构与高并发系统设计'.repeat(20)
    expect(await service.start(context, { jd_text: jd, company: '示例', position: '后端工程师' })).toEqual({ prep_id: 'prep-1' })
    expect((await repository.getPrep('prep-1', 'user-a'))?.jd_text).toBe(jd)
    await service.runPrepTask(dispatched[0]!)
    expect(await service.get(context, 'prep-1')).toMatchObject({ status: 'done', risk_summary: '并发是风险' })
    const stored = await repository.getPrep('prep-1', 'user-a')
    const strategyPrompt = generation.mock.calls.find(([, messages]) => messages[0]?.content.includes('面试策略引擎'))?.[1][1]?.content
    expect(strategyPrompt).toContain(longSummary)
    const riskPrompt = generation.mock.calls.find(([, messages]) => messages[0]?.content.includes('风险评估引擎'))?.[1][1]?.content
    expect(riskPrompt).toContain('已观察知识点')
    expect(riskPrompt).not.toContain('误报-')
    expect(stored!.result!.profile).toMatchObject({ weak_points: [{ point: '已观察知识点', source: 'session' }] })
    expect(typeof stored?.result?.company_report).toBe('string')
    expect(JSON.parse(stored!.result!.company_report as string)).toMatchObject({ company_name: '示例', tech_stack: ['TypeScript'] })
    expect(await service.tree(context, 'prep-1')).toMatchObject({ root_nodes: ['tech'] })
    expect(predicted).toEqual(['并发控制'])
    expect(await repository.getPrep('prep-1', 'user-b')).toBeUndefined()
    repository.close()
  })

  for (const scenario of [
    { name: 'no material', resume: '', observed: false, knownRole: true, write: false, empty: true },
    { name: 'only prior predictions and statistics', resume: '   ', observed: false, knownRole: true, write: false },
    { name: 'a resume placeholder', resume: '未上传简历', observed: false, knownRole: true, write: false },
    { name: 'an observed weakness alone', resume: '', observed: true, knownRole: true, write: true },
    { name: 'a resume alone', resume: '负责订单服务', observed: false, knownRole: true, write: true },
    { name: 'a placeholder role even with a resume', resume: '负责订单服务', observed: false, knownRole: false, write: false },
  ]) test(`isolates fit and strategy predictions and guards writes with ${scenario.name}`, async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    const profiles = new MemoryProfileRepository()
    const profile = new ProfileService(dependencyStub<ProfileDependencies>({ repository: profiles }))
    const initial = defaultProfile()
    const role = '后端工程师'
    const yesterday = new Date(Date.now() - 86_400_000).toISOString()
    if (!scenario.empty) {
      initial.stats.total_sessions = 42
      initial.weak_points = [
        ...[1, 2, 3].map(i => ({ point: `跨岗假设${i}`, topic: '前端工程师', source: 'predicted', times_seen: 5, last_seen: yesterday })),
        { point: '同岗假设', topic: role, source: 'predicted', last_seen: yesterday },
        { point: '过期假设', topic: role, source: 'predicted', last_seen: '2010-01-01' },
        { point: '占位假设', topic: '技术岗位', source: 'predicted', last_seen: yesterday },
      ]
    }
    if (scenario.observed) initial.weak_points.push({ point: '真实观察', source: 'session' })
    await profiles.save('user-a', initial)
    const writes = spyOn(profile, 'addPredictedWeakPoints')
    const tasks: TaskRecord[] = []
    const deps = dependencies(repository, {
      async enqueue(input) { const task = queued(input); tasks.push(task); return task },
      async get() { return undefined },
    }, profile)
    deps.resume.text = async () => scenario.resume
    const original = new CopilotAi()
    let fitPrompt = ''; let strategyPrompt = ''
    deps.ai.complete = async (request, messages) => {
      const response = await original.complete(request, messages)
      if (messages[0]?.content.includes('JD 分析引擎') && !scenario.knownRole) return JSON.stringify({ ...JSON.parse(response), role_title: '技术岗位' })
      if (messages[0]?.content.includes('匹配分析引擎')) {
        fitPrompt = messages[1]!.content
        const fit = JSON.parse(response)
        fit.gaps.push({ point: '同岗假设', risk: 'high', mitigation: '复查' })
        return JSON.stringify(fit)
      }
      if (messages[0]?.content.includes('面试策略引擎')) strategyPrompt = messages[1]!.content
      return response
    }
    const service = new CopilotPrepService(deps)
    try {
      const { prep_id } = await service.start(context, { jd_text: '开发服务端应用' })
      await service.runPrepTask(tasks[0]!)
      expect(fitPrompt).toContain('开发服务端应用')
      for (const point of ['同岗假设', '跨岗假设', '过期假设', '占位假设']) expect(fitPrompt).not.toContain(point)
      expect(fitPrompt.includes('真实观察')).toBe(scenario.observed)
      expect(strategyPrompt.includes('后端工程师：同岗假设')).toBe(scenario.knownRole && !scenario.empty)
      for (const point of ['跨岗假设', '过期假设', '占位假设']) expect(strategyPrompt).not.toContain(point)
      const report = await service.get(context, prep_id)
      expect(JSON.stringify(report.fit_report)).toContain('并发控制')
      if (!scenario.write && scenario.knownRole) expect(JSON.stringify(report.fit_report)).toContain('待核实')
      expect(writes).toHaveBeenCalledTimes(scenario.write ? 1 : 0)
      const stored = await profiles.load('user-a')
      if (scenario.write) {
        expect(Date.parse(stored.weak_points.find(point => point.point === '同岗假设')!.last_seen!)).toBeGreaterThan(Date.parse(yesterday))
        expect(stored.weak_points).toContainEqual(expect.objectContaining({ point: '并发控制', topic: role, source: 'predicted' }))
      } else expect(stored).toEqual(initial)
    } finally { writes.mockRestore(); repository.close() }
  })

  for (const stage of ['strategy summary', 'profile write lock']) test(`losing the lease at the ${stage} stops stale work`, async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    const tasks: TaskRecord[] = []
    const profiles = new MemoryProfileRepository()
    const profile = new ProfileService(dependencyStub<ProfileDependencies>({ repository: profiles }))
    const deps = dependencies(repository, {
      async enqueue(input) { const task = queued(input); tasks.push(task); return task },
      async get() { return undefined },
    }, profile)
    const generation = spyOn(deps.ai, 'complete')
    let lost = false
    const summary = profile.summary.bind(profile)
    profile.summary = async (...args) => {
      if (stage === 'strategy summary' && args[3]?.predictionRole) lost = true
      return summary(...args)
    }
    const update = profiles.update.bind(profiles)
    profiles.update = (userId, mutate) => {
      if (stage === 'profile write lock') lost = true
      return update(userId, mutate)
    }
    const service = new CopilotPrepService(deps)
    try {
      const { prep_id } = await service.start(context, { jd_text: '后端系统设计' })
      const task = { ...tasks[0]!, async assertActive() { if (lost) throw new Error('lease lost') } }
      await expect(service.runPrepTask(task)).rejects.toThrow('lease lost')
      expect(generation.mock.calls.some(([, messages]) => messages[0]?.content.includes('面试策略引擎'))).toBe(stage === 'profile write lock')
      expect((await repository.getPrep(prep_id, 'user-a'))?.status).toBe(stage === 'profile write lock' ? 'done' : 'running')
      expect((await profiles.load('user-a')).weak_points).toEqual([])
    } finally { generation.mockRestore(); repository.close() }
  })

  test('keeps same-text predictions and review context scoped to each JD role when position is blank', async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    const dispatched: TaskRecord[] = []
    const deps = dependencies(repository, {
      async enqueue(input) { const task = queued(input); dispatched.push(task); return task },
      async get() { return undefined },
    })
    let sequence = 0
    deps.ids = { next: () => `prep-${++sequence}` }
    const predictionWrites: Array<{ topic: string; points: string[] }> = []
    deps.profile.addPredictedWeakPoints = async ({ topic, points }) => { predictionWrites.push({ topic, points }) }
    const original = new CopilotAi()
    deps.ai.complete = async (context, messages) => {
      const response = await original.complete(context, messages)
      if (!messages[0]?.content.includes('JD 分析引擎')) return response
      const role = messages[1]?.content.includes('平台运维') ? '平台工程师' : '后端工程师'
      return JSON.stringify({ ...JSON.parse(response), role_title: role })
    }
    const prep = new CopilotPrepService(deps)
    const reviewRoles: Array<string | undefined> = []
    const sessions = new CopilotSessionService({
      repository,
      ids: { next: () => `review-${++sequence}` },
      reviews: {
        async analyzeConversation(_context, input) {
          reviewRoles.push(input.position)
          return { session_id: input.sessionId, status: 'pending' }
        },
        async ensureSubmitted() { return false },
        async status() { return 'pending' },
      },
    })
    try {
      for (const [index, input] of [
        { jd_text: '负责后端架构和高并发服务' },
        { jd_text: '负责平台运维和高并发调度' },
        { jd_text: '负责后端架构和高并发服务', position: '服务端负责人' },
      ].entries()) {
        const { prep_id } = await prep.start(context, input)
        await prep.runPrepTask(dispatched[index]!)
        const at = new Date().toISOString()
        const sessionId = `session-${index}`
        await repository.saveSession({
          session_id: sessionId, user_id: 'user-a', prep_id, status: 'stopped',
          conversation: [{ role: 'hr', text: '如何控制并发？', at }, { role: 'candidate', text: '使用队列和限流。', at }],
          turn_count: 2, created_at: at, updated_at: at,
        })
        await sessions.review(context, sessionId)
      }
      const roles = ['后端工程师', '平台工程师', '服务端负责人']
      expect(predictionWrites).toEqual(roles.map(topic => ({ topic, points: ['并发控制'] })))
      expect(reviewRoles).toEqual(roles)
    } finally { repository.close() }
  })
})

describe('Copilot realtime', () => {
  test('prep details, strategy navigation and live advice use the same evidence when reopening a saved prep', async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    const deps = dependencies(repository, { async enqueue(input) { return queued(input) }, async get() { return undefined } })
    const prep = new CopilotPrepService(deps)
    const advice = spyOn(deps.ai, 'stream')
    const jdAnalysis = { role_title: '后端工程师' }
    const fitReport = { gaps: [{ point: '岗位要求熟悉事件循环', risk: 'high' }] }
    const question = '请解释事件循环'
    try {
      for (const contaminated of [true, false]) {
        const id = contaminated ? 'mixed-profile' : 'observed-profile'
        const assertion = contaminated ? '事件循环是你已经证实的薄弱点' : '结合项目说明调用栈'
        const node = { id: 'runtime', intent: 'technical', topic: '事件循环', risk_level: 'danger', sample_questions: [question], children: [], recommended_points: [assertion], trigger_condition: assertion }
        const tree = { root_nodes: ['runtime'], nodes: { runtime: node } }
        const riskMap = [{ node_id: 'runtime', risk_level: 'danger', reason: assertion, avoidance_strategy: assertion }]
        const hints = [{ node_id: 'runtime', must_know: [assertion], safe_talking_points: [assertion], redirect_suggestion: assertion }]
        await repository.createPrep({ prepId: id, userId: 'user-a', company: '', position: '', jdText: 'JD' })
        await repository.completePrep(id, 'user-a', {
          profile: { weak_points: [{ point: '事件循环', source: contaminated ? 'predicted' : 'observed' }] },
          jd_analysis: jdAnalysis, fit_report: fitReport, question_strategy_tree: tree,
          risk_map: riskMap, risk_summary: assertion, prep_hints: hints,
        })
        const details = await prep.get(context, id)
        const strategy = await prep.tree(context, id)
        expect(details).toMatchObject({ jd_analysis: jdAnalysis, fit_report: fitReport })
        expect(strategy).toMatchObject({ root_nodes: tree.root_nodes, nodes: { runtime: { sample_questions: [question], children: [] } } })
        const events: CopilotServerEvent[] = []
        const connection = new CopilotRealtimeService(deps).connect(context, id, async event => { events.push(event) })
        try {
          await connection.handle({ type: 'start', prep_id: id })
          await connection.handle({ type: 'manual', text: question })
          const update = events.find(event => event.type === 'copilot_update')
          const prompt = advice.mock.calls.at(-1)?.[1][1]?.content
          expect(update?.tree_position).toBe('runtime')
          expect(prompt).toContain(question)
          if (contaminated) {
            for (const result of [details, strategy, events]) expect(JSON.stringify(result)).not.toContain(assertion)
            expect(prompt).not.toContain(assertion)
          } else {
            expect(details).toMatchObject({ risk_summary: assertion, risk_map: riskMap, prep_hints: hints })
            expect(strategy).toEqual(tree)
            expect(update?.recommended_points).toEqual([assertion])
            expect(prompt).toContain(assertion)
          }
        } finally { await connection.close() }
      }
    } finally { repository.close() }
  })

  test('replaces risk hints derived from a mixed legacy profile in both realtime events', async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    const deps = dependencies(repository, { async enqueue(input) { return queued(input) }, async get() { return undefined } })
    const confirmed = { point: '并发控制', source: 'session' }
    const forecast = { point: '事件循环', source: 'predicted', last_seen: '2020-01-01T00:00:00Z' }
    const unsafe = '你的事件循环是已知薄弱点，请绕开'
    const safe = '先解释锁，再举项目实例'
    try {
      for (const [id, points, hint] of [
        ['old', [confirmed, forecast], unsafe], ['missing', undefined, unsafe], ['clean', [confirmed], safe],
      ] as const) {
        await repository.createPrep({ prepId: id, userId: 'user-a', company: '', position: '', jdText: 'JD' })
        await repository.completePrep(id, 'user-a', {
          profile: { weak_points: points },
          question_strategy_tree: { root_nodes: ['tech'], nodes: { tech: { id: 'tech', topic: '事件循环', intent: 'technical', sample_questions: ['解释事件循环'], risk_level: 'danger', children: [] } } },
          prep_hints: [{ node_id: 'tech', safe_talking_points: [hint], redirect_suggestion: hint }],
        })
        const events: CopilotServerEvent[] = []
        const connection = new CopilotRealtimeService(deps).connect(context, id, async event => { events.push(event) })
        try {
          await connection.handle({ type: 'start', prep_id: id })
          await connection.handle({ type: 'manual', text: '请解释事件循环' })
          const update = events.find(event => event.type === 'copilot_update')
          const alert = events.find(event => event.type === 'risk_alert')
          if (id !== 'clean') {
            expect(update?.prep_hint?.safe_talking_points).toEqual([])
            expect(update?.prep_hint?.redirect_suggestion).toBeTruthy()
            expect(update?.prep_hint?.redirect_suggestion).not.toContain(unsafe)
            expect(alert?.message).toBe(update?.prep_hint?.redirect_suggestion)
          } else {
            expect(update?.prep_hint).toEqual({ safe_talking_points: [safe], redirect_suggestion: safe })
            expect(alert?.message).toBe(safe)
          }
        } finally { await connection.close() }
      }
    } finally { repository.close() }
  })

  test('filters a legacy preparation snapshot before composing advice and monitor prompts', async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    await repository.createPrep({ prepId: 'old', userId: 'user-a', company: '', position: '', jdText: 'JD' })
    await repository.completePrep('old', 'user-a', { profile: { weak_points: snapshotWeakPoints }, question_strategy_tree: { nodes: {} } })
    const deps = dependencies(repository, { async enqueue(input) { return queued(input) }, async get() { return undefined } })
    const advice = spyOn(deps.ai, 'stream')
    const monitor = spyOn(deps.ai, 'complete')
    const connection = new CopilotRealtimeService(deps).connect(context, 'old-live', async () => {})
    try {
      await connection.handle({ type: 'start', prep_id: 'old' })
      await connection.handle({ type: 'manual', text: '面试问题' })
      for (const prompt of [advice.mock.calls[0]?.[1][1]?.content, monitor.mock.calls[0]?.[1][1]?.content]) {
        expect(prompt).toContain('已观察知识点')
        expect(prompt).not.toContain('误报-')
      }
    } finally { await connection.close(); repository.close() }
  })

  for (const mode of ['invalid', 'missing', 'valid'] as const) test(`handles ${mode} model updates before publishing realtime events`, async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    await repository.createPrep({ prepId: 'ready', userId: 'user-a', company: '', position: '', jdText: 'JD' })
    await repository.completePrep('ready', 'user-a', { question_strategy_tree: { nodes: {} } })
    const deps = dependencies(repository, { async enqueue(input) { return queued(input) }, async get() { return undefined } })
    const calls: string[] = []
    deps.ai.complete = async (_context, messages) => {
      const hr = messages.some(message => message.content.includes('分析 HR'))
      calls.push(hr ? 'hr' : 'monitor')
      if (mode === 'missing') return '{}'
      return JSON.stringify(hr
        ? { type: 'error', style: mode === 'invalid' ? {} : '细致', focus: '', satisfaction_signals: '', advice: '', extension: { kept: true } }
        : { type: 'error', phase: 'technical', last_answer_feedback: '', covered_topics: mode === 'invalid' ? [3] : [], uncovered_topics: [], strategy_tip: '', extension: { kept: true } })
    }
    const events: Array<Record<string, unknown>> = []
    const connection = new CopilotRealtimeService(deps).connect(context, 'live', async event => { events.push(event) })
    try {
      await connection.handle({ type: 'start', prep_id: 'ready' })
      for (const text of ['问题一', '问题二', '问题三']) await connection.handle({ type: 'manual', text })
      expect(calls.filter(call => call === 'hr')).toHaveLength(1)
      expect(calls.filter(call => call === 'monitor')).toHaveLength(3)
      expect(events.filter(event => event.type === 'hr_profile_update')).toHaveLength(mode === 'valid' ? 1 : 0)
      expect(events.filter(event => event.type === 'monitor_update')).toHaveLength(mode === 'valid' ? 3 : 0)
      expect(events.some(event => event.type === 'error')).toBeFalse()
      if (mode === 'valid') expect(events.find(event => event.type === 'hr_profile_update')).toMatchObject({ extension: { kept: true } })
      expect((await repository.loadSession('live', 'user-a'))?.turn_count).toBe(3)
    } finally { await connection.close(); repository.close() }
  })

  test.each(['generic', 'deepseek'] as const)('streams a visible answer with saved %s reasoning through the real provider', async (compatibility) => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    await repository.createPrep({ prepId: 'ready', userId: 'user-a', company: '', position: '', jdText: 'JD' })
    await repository.completePrep('ready', 'user-a', { question_strategy_tree: { nodes: {} } })
    const deps = dependencies(repository, { async enqueue(input) { return queued(input) }, async get() { return undefined } })
    const stored = await deps.settings.loadProvider('user-a')
    deps.settings.loadProvider = async () => ({ ...stored, llm: { api_base: 'https://example.test/v1', api_key: 'synthetic', model: 'test-model', compatibility, temperature: 0.7, use_platform: false, reasoning_effort: 'high' } })
    const requests: Array<Record<string, unknown>> = []
    const usage: Array<{ completionTokens?: number }> = []
    const factory = new OpenAiChatDriverFactory({ fetch: (async (_input, init) => {
      const body = JSON.parse(String(init?.body))
      if (!body.stream) return Response.json({ choices: [{ message: { content: '{}' } }] })
      requests.push(body)
      // The synthetic model needs 1024 thinking tokens before it can produce an answer.
      const exhausted = Number(body.max_completion_tokens ?? body.max_tokens) <= 1024
      const chunks = [
        { choices: [{ index: 0, delta: exhausted ? {} : { content: '先讲结论，再给例子。' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: exhausted ? 'length' : 'stop' }] },
        { choices: [], usage: { prompt_tokens: 20, completion_tokens: exhausted ? 600 : 1040 } },
      ]
      return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    }) as typeof fetch })
    deps.ai = new AiService(deps.settings, { llm: { api_base: '', api_key: '', model: '' }, embedding: { api_base: '', api_key: '', api_model: '' }, dailyCallLimit: 0, tokenLimit: 0, tokenWindow: 'day' }, {
      async check() {}, async status() { return { source: 'user', used: 0, limit: null, unit: 'token', window: 'day' } }, async record(value) { usage.push(value) },
    }, factory)
    const events: Array<Record<string, unknown>> = []
    const connection = new CopilotRealtimeService(deps).connect(context, 'reasoning', async event => { events.push(event) })
    try {
      await connection.handle({ type: 'start', prep_id: 'ready' })
      await connection.handle({ type: 'manual', text: '请解释事件循环' })
      expect(requests).toHaveLength(1)
      expect(requests[0]?.reasoning_effort).toBe('high')
      expect(events.filter(event => event.type === 'answer_chunk').map(event => event.text).join('')).toBe('先讲结论，再给例子。')
      expect(events.find(event => event.type === 'answer_done')).toMatchObject({ chunk_count: 1 })
      expect(usage).toContainEqual(expect.objectContaining({ completionTokens: 1040 }))
    } finally { await connection.close(); repository.close() }
  })

  test('streams protocol events and restores conversation on reconnect', async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    await repository.createPrep({ prepId: 'ready', userId: 'user-a', company: '', position: '', jdText: 'JD' })
    await repository.completePrep('ready', 'user-a', { question_strategy_tree: { root_nodes: ['tech'], nodes: { tech: { id: 'tech', topic: 'TypeScript', sample_questions: ['解释事件循环'], intent: 'technical', risk_level: 'danger', children: [], recommended_points: ['调用栈'] } }, phase_order: [] }, prep_hints: [{ node_id: 'tech', safe_talking_points: ['项目'], redirect_suggestion: '先讲项目' }], fit_report: { highlights: [{ point: '经验' }] }, profile: { weak_points: [] }, jd_analysis: { required_skills: [{ skill: 'TypeScript' }] } })
    const tasks: PersistentTaskDispatcher = { async enqueue(input) { return queued(input) }, async get() { return undefined } }
    const service = new CopilotRealtimeService(dependencies(repository, tasks))
    const events: Array<Record<string, unknown>> = []
    const connection = service.connect(context, 'live-1', async (event) => { events.push(event) })
    await connection.handle({ type: 'start', prep_id: 'ready' })
    await connection.handle({ type: 'manual', text: '请解释事件循环' })
    expect(events.some((event) => event.type === 'started')).toBeTrue()
    expect(events.some((event) => event.type === 'copilot_update' && event.tree_position === 'tech')).toBeTrue()
    expect(events.some((event) => event.type === 'risk_alert')).toBeTrue()
    expect(events.filter((event) => event.type === 'answer_chunk').map((event) => event.text).join('')).toContain('先讲结论')
    await connection.close()

    const resumed = service.connect(context, 'live-1', async () => {})
    await resumed.handle({ type: 'start', prep_id: 'ready' })
    await resumed.handle({ type: 'candidate_response', text: '我会结合任务队列解释' })
    expect(await repository.loadSession('live-1', 'user-a')).toMatchObject({ turn_count: 1, conversation: [{ role: 'hr' }, { role: 'candidate' }] })
    await resumed.close(); repository.close()
  })

  test('preserves unmatched negative confidence and null/empty strategy fields', async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    const tasks: PersistentTaskDispatcher = { async enqueue(input) { return queued(input) }, async get() { return undefined } }
    await repository.createPrep({ prepId: 'empty', userId: 'user-a', company: '', position: '', jdText: 'JD' })
    await repository.completePrep('empty', 'user-a', { question_strategy_tree: { nodes: {} } })
    const events: unknown[] = []
    const connection = new CopilotRealtimeService(dependencies(repository, tasks)).connect(context, 'unmatched', async (event) => { events.push(event) })
    try {
      await connection.handle({ type: 'start', prep_id: 'empty' })
      await connection.handle({ type: 'manual', text: '问题' })
      expect(events).toContainEqual({ type: 'copilot_update', intent: 'technical', tree_position: null, topic: '', confidence: -1, recommended_points: [], children: [], prep_hint: null })
      expect(events).toContainEqual({ type: 'progress', message: '未配置 DashScope API Key，请使用手动输入' })
    } finally { await connection.close(); repository.close() }
  })

  test('finishes answer metrics when a provider stream fails after a partial answer', async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    const tasks: PersistentTaskDispatcher = { async enqueue(input) { return queued(input) }, async get() { return undefined } }
    await repository.createPrep({ prepId: 'ready', userId: 'user-a', company: '', position: '', jdText: 'JD' })
    await repository.completePrep('ready', 'user-a', { question_strategy_tree: { nodes: {} } })
    const deps = dependencies(repository, tasks)
    deps.ai.stream = async function* (_context, messages) {
      if (messages.some((message) => message.content.includes('说一个字'))) return
      yield '部分回答'
      throw new Error('合成流错误')
    }
    const events: Array<Record<string, unknown>> = []
    const connection = new CopilotRealtimeService(deps).connect(context, 'partial', async (event) => { events.push(event) })
    try {
      await connection.handle({ type: 'start', prep_id: 'ready' })
      await expect(connection.handle({ type: 'manual', text: '问题' })).rejects.toThrow('合成流错误')
      const update = events.findIndex((event) => event.type === 'copilot_update')
      const answer = events.slice(update).filter((event) => ['answer_chunk', 'answer_done'].includes(String(event.type)))
      expect(answer[0]).toEqual({ type: 'answer_chunk', text: '部分回答' })
      expect(answer.at(-1)).toMatchObject({ type: 'answer_done', chunk_count: 1 })
      expect(events.filter((event) => event.type === 'answer_done')).toHaveLength(1)
    } finally { await connection.close(); repository.close() }
  })

  test('a new question cancels a pending answer while preserving both turns', async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    await repository.createPrep({ prepId: 'ready', userId: 'user-a', company: '', position: '', jdText: 'JD' })
    await repository.completePrep('ready', 'user-a', { question_strategy_tree: { nodes: {} } })
    const deps = dependencies(repository, { async enqueue(input) { return queued(input) }, async get() { return undefined } })
    const entered = Promise.withResolvers<void>()
    let aborted = false
    deps.ai.stream = async function* (ctx, messages, options) {
      expect(options).toMatchObject({ reasoningEffort: 'none', maxTokens: 600 })
      if (messages.some(message => message.content.includes('HR 最新发言：第一题'))) {
        entered.resolve()
        await new Promise<void>(resolve => ctx.signal.addEventListener('abort', () => { aborted = true; resolve() }, { once: true }))
        yield '过期回答'
      } else yield '新回答'
    }
    const events: Array<Record<string, unknown>> = []
    const connection = new CopilotRealtimeService(deps).connect(context, 'cancel', async event => { events.push(event) })
    try {
      await connection.handle({ type: 'start', prep_id: 'ready' })
      const first = connection.handle({ type: 'manual', text: '第一题' })
      await within(entered.promise)
      const second = connection.handle({ type: 'manual', text: '第二题' })
      await within(Promise.all([first, second]))
      expect(aborted).toBeTrue()
      expect(events.filter(event => event.type === 'answer_chunk').map(event => event.text)).toEqual(['新回答'])
      expect((await repository.loadSession('cancel', 'user-a'))?.conversation.map(turn => turn.text)).toEqual(['第一题', '第二题'])
    } finally { await connection.close(); repository.close() }
  })

  test('stops ASR before waiting for a handshake that only stop can release', async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    const tasks: PersistentTaskDispatcher = { async enqueue(input) { return queued(input) }, async get() { return undefined } }
    await repository.createPrep({ prepId: 'ready', userId: 'user-a', company: '', position: '', jdText: 'JD' })
    await repository.completePrep('ready', 'user-a', { question_strategy_tree: { nodes: {} } })
    const deps = dependencies(repository, tasks)
    const config = await deps.settings.loadProvider('user-a')
    deps.settings.loadProvider = async () => ({ ...config, services: { ...config.services!, dashscope_api_key: 'synthetic' } })
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let stopped = 0
    deps.asr = { create() { return { async start() { entered.resolve(); await release.promise }, sendAudio() { return true }, async stop() { stopped += 1; release.resolve() } } } }
    let warmups = 0
    deps.ai.stream = async function* () { warmups += 1; yield 'must not start after close' }
    const events: unknown[] = []
    const connection = new CopilotRealtimeService(deps).connect(context, 'closing', async (event) => { events.push(event) })
    const started = connection.handle({ type: 'start', prep_id: 'ready' })
    try {
      await entered.promise
      const count = events.length
      const closed = connection.close()
      expect(connection.close()).toBe(closed)
      await within(Promise.all([started, closed]))
      await connection.handle({ type: 'start', prep_id: 'ready' })
      expect(events).toHaveLength(count)
      expect(stopped).toBe(1)
      expect(warmups).toBe(0)
    } finally { release.resolve(); await connection.close(); repository.close() }
  })

  test('does not create ASR when close arrives before startup dependencies finish', async () => {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    const tasks: PersistentTaskDispatcher = { async enqueue(input) { return queued(input) }, async get() { return undefined } }
    await repository.createPrep({ prepId: 'ready', userId: 'user-a', company: '', position: '', jdText: 'JD' })
    await repository.completePrep('ready', 'user-a', { question_strategy_tree: { nodes: {} } })
    const deps = dependencies(repository, tasks)
    const config = await deps.settings.loadProvider('user-a')
    deps.settings.loadProvider = async () => ({ ...config, services: { ...config.services!, dashscope_api_key: 'synthetic' } })
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    deps.settings.loadProvider = async () => { entered.resolve(); await release.promise; return { ...config, services: { ...config.services!, dashscope_api_key: 'synthetic' } } }
    let created = 0
    deps.asr = { create() { created += 1; throw new Error('must not create ASR after close') } }
    const events: unknown[] = []
    const connection = new CopilotRealtimeService(deps).connect(context, 'closing-before-asr', async (event) => { events.push(event) })
    const started = connection.handle({ type: 'start', prep_id: 'ready' })
    try {
      await within(entered.promise)
      const count = events.length
      const closed = connection.close()
      release.resolve()
      await within(Promise.all([started, closed]))
      expect(created).toBe(0)
      expect(events).toHaveLength(count)
    } finally { release.resolve(); await connection.close(); repository.close() }
  })
})


describe('Copilot independent desktop channels', () => {
  async function fixture(failMicrophone = false) {
    const repository = new BunCopilotRepository(await databasePath()); repository.initialize()
    await repository.createPrep({ prepId: 'dual', userId: 'user-a', company: '', position: '', jdText: 'JD' })
    await repository.completePrep('dual', 'user-a', { question_strategy_tree: { nodes: {} } })
    const deps = dependencies(repository, { async enqueue(input) { return queued(input) }, async get() { return undefined } })
    const config = await deps.settings.loadProvider('user-a')
    deps.settings.loadProvider = async () => ({ ...config, services: { ...config.services!, dashscope_api_key: 'synthetic' } })
    const inputs: Array<Parameters<CopilotDependencies['asr']['create']>[0]> = []
    const audio: Uint8Array[][] = [[], []]
    const stopped = [0, 0]
    deps.asr = { create(input) {
      const index = inputs.length; inputs.push(input)
      return { async start() { if (failMicrophone && index === 1) throw new Error('microphone ASR offline') }, sendAudio(bytes) { audio[index]!.push(bytes); return true }, async stop() { stopped[index]! += 1 } }
    } }
    const events: unknown[] = []
    const connection = new CopilotRealtimeService(deps).connect(context, 'dual-session', async (event) => { events.push(event) })
    await connection.handle({ type: 'start', prep_id: 'dual', audio_mode: 'dual' })
    return { repository, inputs, audio, stopped, events, connection }
  }

  test('routes independent PCM and binds roles to source even if the recognizer says otherwise', async () => {
    const f = await fixture()
    try {
      expect(f.inputs).toHaveLength(2)
      expect(f.inputs.every((input) => !input.roleDetector)).toBeTrue()
      expect(f.events).toContainEqual({ type: 'started', session_id: 'dual-session', audio_ready: true })
      f.connection.audio(Uint8Array.from([1, 0]), 'system')
      f.connection.audio(Uint8Array.from([2, 0]), 'microphone')
      expect(f.audio).toEqual([[Uint8Array.from([1, 0])], [Uint8Array.from([2, 0])]])
      await f.inputs[1]!.onInterim('我的回答')
      await f.inputs[1]!.onFinal('我的回答', 'hr')
      expect(f.events).toContainEqual({ type: 'asr_interim', text: '我的回答', role: 'candidate' })
      expect(f.events).not.toContainEqual(expect.objectContaining({ type: 'copilot_update' }))
      await f.inputs[0]!.onFinal('对方的问题', 'candidate')
      const stored = await f.repository.loadSession('dual-session', 'user-a')
      expect(stored?.conversation.map(({ role, text }) => ({ role, text }))).toEqual([{ role: 'candidate', text: '我的回答' }, { role: 'hr', text: '对方的问题' }])
      expect(stored?.turn_count).toBe(1)
      await f.connection.close()
      expect(f.stopped).toEqual([1, 1])
      const count = f.events.length
      await f.inputs[0]!.onFinal('late')
      await f.inputs[1]!.onInterim('late')
      f.connection.audio(Uint8Array.from([3, 0]), 'system')
      expect(f.events).toHaveLength(count)
      expect(f.audio[0]).toHaveLength(1)
    } finally { await f.connection.close(); f.repository.close() }
  })

  test('releases both sessions if the second ASR cannot start', async () => {
    const f = await fixture(true)
    try {
      expect(f.stopped).toEqual([1, 1])
      expect(f.events).toContainEqual({ type: 'started', session_id: 'dual-session', audio_ready: false })
      f.connection.audio(Uint8Array.from([1, 0]), 'system')
      expect(f.audio).toEqual([[], []])
    } finally { await f.connection.close(); f.repository.close() }
  })

  test('a live channel error stops both sessions and rejects late transcripts', async () => {
    const f = await fixture()
    try {
      await f.inputs[1]!.onError('connection lost')
      expect(f.stopped).toEqual([1, 1])
      const count = f.events.length
      await f.inputs[0]!.onFinal('late')
      expect(f.events).toHaveLength(count)
    } finally { await f.connection.close(); f.repository.close() }
  })
})
