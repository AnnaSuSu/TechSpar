import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  LongTranscriptionService,
  RecordingService,
  type CandidateProfilePort,
  type ChatMessage,
  type PersistentTaskDispatcher,
  type ProviderSettingsRepository,
  type RequestContext,
  type TaskRecord,
  type TextGenerationUseCases,
} from '@techspar/core'
import { BunInterviewSessionRepository } from '@techspar/db'

const directories: string[] = []
async function databasePath(): Promise<string> { const directory = await mkdtemp(join(tmpdir(), 'techspar-recording-')); directories.push(directory); return join(directory, 'techspar.db') }
afterEach(async () => { while (directories.length) await rm(directories.pop()!, { recursive: true, force: true }) })

const context: RequestContext = { requestId: 'recording-test', userId: 'user-a', signal: new AbortController().signal }

const evaluationSummary: CandidateProfilePort['summary'] = async (_userId, topic, _query, options) =>
  topic ? '历史情景和到期复习' : options?.includePredictions === false ? '已观察知识点' : '未经验证的预测'

function expectCurrentRecordingOnly(prompt: string) {
  expect(prompt).toContain('已观察知识点')
  expect(prompt).toContain('画像仅用于 overall.longitudinal')
  expect(prompt).toContain('评分只依据本次录音')
  expect(prompt).not.toMatch(/历史情景和到期复习|未经验证的预测/)
}

class Replies implements TextGenerationUseCases {
  calls: ChatMessage[][] = []
  constructor(private readonly replies: string[]) {}
  async complete(_context: RequestContext, messages: readonly ChatMessage[]): Promise<string> { this.calls.push([...messages]); const reply = this.replies.shift(); if (reply === undefined) throw new Error('Unexpected LLM call'); return reply }
  async *stream(): AsyncIterable<string> { yield '' }
}

function task(taskId: string): TaskRecord { return { task_id: taskId, user_id: 'user-a', type: 'recording_review', status: 'running', payload: { session_id: taskId }, result: null, error: null, attempts: 1, created_at: '', updated_at: '' } }

describe('long recording transcription', () => {
  test('loads per-user credentials and keeps the legacy response payload input', async () => {
    let received = ''
    const settings: ProviderSettingsRepository = {
      async loadProvider() { return { services: { dashscope_api_key: 'ds', tavily_api_key: '', oss_access_key_id: 'ak', oss_access_key_secret: 'secret', oss_bucket: 'bucket', oss_endpoint: 'oss.example.test' } } }, async saveProvider() {},
      async loadTraining() { return { num_questions: 10, divergence: 3 } }, async saveTraining() {}, async loadLastReindexAt() { return '' }, async saveLastReindexAt() {}, async loadSystem() { return undefined }, async saveSystem() {},
    }
    const service = new LongTranscriptionService(settings, { async transcribe(input) { received = `${input.services.oss_bucket}:${input.suffix}:${input.bytes.length}`; return '转写结果' } })
    expect(await service.transcribe(context, new Uint8Array([1, 2, 3]), '.webm')).toBe('转写结果')
    expect(received).toBe('bucket:.webm:3')
  })
})

describe('recording review', () => {
  const pair = { id: 1, question: '解释事件循环', answer: '任务队列', focus_area: '运行时' }
  const failures: Array<{ name: string; mode: 'dual' | 'solo'; replies: unknown[]; preservesQa?: boolean }> = [
    { name: 'duplicate question IDs', mode: 'dual', replies: [{ qa_pairs: [pair, { ...pair, id: '1' }] }] },
    { name: 'empty question ID', mode: 'dual', replies: [{ qa_pairs: [{ ...pair, id: '' }] }] },
    { name: 'invalid answer', mode: 'dual', replies: [{ qa_pairs: [{ ...pair, answer: {} }] }] },
    { name: 'unknown score ID', mode: 'dual', replies: [{ qa_pairs: [pair] }, { scores: [{ question_id: 2, score: 8 }], overall: { avg_score: 8 } }], preservesQa: true },
    { name: 'duplicate score IDs', mode: 'dual', replies: [{ qa_pairs: [pair] }, { scores: [{ question_id: 1, score: 8 }, { question_id: '1', score: 8 }], overall: { avg_score: 8 } }], preservesQa: true },
    { name: 'out of range score', mode: 'dual', replies: [{ qa_pairs: [pair] }, { scores: [{ question_id: 1, score: 11 }], overall: { avg_score: 8 } }], preservesQa: true },
    { name: 'invalid topics container', mode: 'solo', replies: [{ topics_covered: {}, overall: { avg_score: 8 } }] },
    { name: 'out of range topic score', mode: 'solo', replies: [{ topics_covered: [{ id: 1, topic: '运行时', score: -1 }], overall: { avg_score: 8 } }] },
    { name: 'duplicate topic IDs', mode: 'solo', replies: [{ topics_covered: [{ id: 1, topic: '运行时', score: 8 }, { id: '1', topic: '缓存', score: 8 }], overall: { avg_score: 8 } }] },
    { name: 'invalid nested overall', mode: 'solo', replies: [{ topics_covered: [], overall: { avg_score: 8, thinking_patterns: { new_gaps: [{}] } } }] },
  ]
  for (const failure of failures) test(`fails ${failure.name} without saving a review or updating the profile`, async () => {
    const sessions = new BunInterviewSessionRepository(await databasePath()); sessions.initialize()
    let profileWrites = 0
    const tasks: PersistentTaskDispatcher = { async enqueue(input) { return task(input.taskId) }, async get() { return undefined } }
    const profile: CandidateProfilePort = { async summary() { return '' }, async targetRole() { return '' }, async updateTargetRole() {}, async afterReview() { profileWrites++; return { extraction: {}, needsRetry: false } } }
    const ai = new Replies(failure.replies.map(value => JSON.stringify(value)))
    const service = new RecordingService({ sessions, tasks, ids: { next: () => 'bad' }, ai, profile, transcription: { async transcribe() { return '' } } })
    try {
      await service.analyze(context, { transcript: '面试官：解释事件循环。候选人：任务队列。', recording_mode: failure.mode })
      await expect(service.runAnalysisTask(task('bad'))).rejects.toThrow()
      const stored = await sessions.get('bad', 'user-a')
      expect(stored).toMatchObject({ status: 'review_failed', scores: [], overall: {} })
      expect(stored?.review).toBeNull()
      expect(stored?.review_error).toBeString()
      expect(stored?.questions).toHaveLength(failure.preservesQa ? 1 : 0)
      if (failure.preservesQa) expect(stored?.transcript).toContainEqual(expect.objectContaining({ role: 'user', content: pair.answer }))
      expect(profileWrites).toBe(0)
    } finally { sessions.close() }
  })

  test.each([true, false])('retries malformed scoring JSON once and preserves extracted questions (recovery=%s)', async (recover) => {
    const sessions = new BunInterviewSessionRepository(await databasePath())
    sessions.initialize()
    const tasks: PersistentTaskDispatcher = { async enqueue(input) { return task(input.taskId) }, async get() { return undefined } }
    const profile: CandidateProfilePort = { async summary() { return '' }, async targetRole() { return '' }, async updateTargetRole() {} }
    const evaluation = { scores: [{ question_id: 1, score: 8 }], overall: { avg_score: 8 } }
    const ai = new Replies([JSON.stringify({ qa_pairs: [pair] }), '{"scores":', recover ? JSON.stringify(evaluation) : 'not json'])
    const service = new RecordingService({ sessions, tasks, ids: { next: () => 'retry' }, ai, profile, transcription: { async transcribe() { return '' } } })
    try {
      await service.analyze(context, { transcript: '面试官：解释事件循环。候选人：任务队列。', recording_mode: 'dual' })
      const result = service.runAnalysisTask(task('retry'))
      if (recover) await result
      else await expect(result).rejects.toThrow('模型未返回有效 JSON')
      const saved = await sessions.get('retry', 'user-a')
      expect(saved?.status).toBe(recover ? 'reviewed' : 'review_failed')
      expect(saved?.questions).toHaveLength(1)
      expect(saved?.scores).toHaveLength(recover ? 1 : 0)
      expect(ai.calls).toHaveLength(3)
      expect(ai.calls[2]![1]).toEqual(ai.calls[1]![1])
    } finally { sessions.close() }
  })

  test('fails truncated JSON without changing a recording task into a completed review', async () => {
    const sessions = new BunInterviewSessionRepository(await databasePath()); sessions.initialize()
    const tasks: PersistentTaskDispatcher = { async enqueue(input) { return task(input.taskId) }, async get() { return undefined } }
    const profile: CandidateProfilePort = { async summary() { return '' }, async targetRole() { return '' }, async updateTargetRole() {}, async afterReview() { throw new Error('must not update profile') } }
    const service = new RecordingService({ sessions, tasks, ids: { next: () => 'truncated' }, ai: new Replies(['{"qa_pairs":']), profile, transcription: { async transcribe() { return '' } } })
    try {
      await service.analyze(context, { transcript: '合成面试对话', recording_mode: 'dual' })
      await expect(service.runAnalysisTask(task('truncated'))).rejects.toThrow()
      expect(await sessions.get('truncated', 'user-a')).toMatchObject({ status: 'review_failed', questions: [], scores: [], overall: {} })
    } finally { sessions.close() }
  })

  test('creates a durable dual-mode task and writes a compatible review', async () => {
    const path = await databasePath()
    const sessions = new BunInterviewSessionRepository(path); sessions.initialize()
    const queued: TaskRecord[] = []
    const tasks: PersistentTaskDispatcher = {
      async enqueue(input) { const value = task(input.taskId); queued.push(value); return value },
      async get() { return undefined },
    }
    let profileWrites = 0
    const profile: CandidateProfilePort = {
      summary: evaluationSummary, async targetRole() { return '' }, async updateTargetRole() {},
      async afterReview({ session }) { profileWrites += 1; expect(session.status).toBe('reviewed'); return { extraction: {}, needsRetry: false } },
    }
    const ai = new Replies([
      JSON.stringify({ qa_pairs: [{ id: 1, question: '解释事件循环', answer: '任务队列与调用栈协作', focus_area: '运行时', topic: 'js' }] }),
      JSON.stringify({ scores: [{ question_id: 1, score: 8, assessment: '核心正确', improvement: '补充微任务', key_missing: ['微任务'] }], overall: { avg_score: 8, summary: '整体清晰', new_weak_points: [{ point: '微任务细节', topic: 'js' }], new_strong_points: [] } }),
    ])
    const service = new RecordingService({ sessions, tasks, ids: { next: () => 'recording-1' }, ai, profile, transcription: { async transcribe() { return '' } } })
    expect(await service.analyze(context, { transcript: '面试官：解释事件循环。候选人：任务队列。', recording_mode: 'dual', company: '示例公司' })).toEqual({ session_id: 'recording-1', status: 'pending' })
    expect(queued).toHaveLength(1)
    expect(await sessions.get('recording-1', 'user-a')).toMatchObject({ mode: 'recording', status: 'reviewing', meta: { recording_mode: 'dual', company: '示例公司' } })
    await service.runAnalysisTask(task('recording-1'))
    expectCurrentRecordingOnly(ai.calls[1]![1]!.content)
    const reviewed = await sessions.get('recording-1', 'user-a')
    expect(reviewed?.questions[0]?.topic).toBe('js')
    expect(reviewed).toMatchObject({ status: 'reviewed', scores: [{ question_id: 1, score: 8, difficulty: 3 }] })
    expect(reviewed?.review).toContain('任务队列与调用栈协作')
    expect(reviewed?.meta.source_transcript).toBeString()
    expect(profileWrites).toBe(1)
    sessions.close()
  })

  test('supports solo mode without inventing question rows', async () => {
    const path = await databasePath()
    const sessions = new BunInterviewSessionRepository(path); sessions.initialize()
    const tasks: PersistentTaskDispatcher = { async enqueue(input) { return task(input.taskId) }, async get() { return undefined } }
    const profile: CandidateProfilePort = { summary: evaluationSummary, async targetRole() { return '' }, async updateTargetRole() {} }
    const ai = new Replies([JSON.stringify({ topics_covered: [{ id: 1, topic: 'RAG', score: 6, assessment: '方向正确' }], overall: { avg_score: 6, summary: '需要补充评估指标', new_weak_points: [] } })])
    const service = new RecordingService({ sessions, tasks, ids: { next: () => 'recording-2' }, ai, profile, transcription: { async transcribe() { return '' } } })
    await service.analyze(context, { transcript: '我介绍一下 RAG。', recording_mode: 'solo' })
    await service.runAnalysisTask(task('recording-2'))
    expectCurrentRecordingOnly(ai.calls[0]![1]!.content)
    expect(await sessions.get('recording-2', 'user-a')).toMatchObject({ status: 'reviewed', questions: [], overall: { avg_score: 6, topics_covered: [{ topic: 'RAG' }] } })
    sessions.close()
  })
})

test('Copilot conversations use durable dual review tasks and retain their source snapshot', async () => {
  const sessions = new BunInterviewSessionRepository(await databasePath()); sessions.initialize()
  const queued: TaskRecord[] = []; const written: string[] = []
  const tasks: PersistentTaskDispatcher = { async enqueue(input) { const value = { ...task(input.taskId), type: input.type }; queued.push(value); return value }, async get() { return undefined } }
  const profile: CandidateProfilePort = { summary: evaluationSummary, async targetRole() { return '' }, async updateTargetRole() {}, async afterReview({ session }) { written.push(session.mode); return { extraction: {}, needsRetry: false } } }
  const ai = new Replies([
    JSON.stringify({ qa_pairs: [{ id: 1, question: '解释事件循环', answer: '调用栈和任务队列' }] }),
    JSON.stringify({ scores: [{ question_id: 1, score: 8 }], overall: { avg_score: 8, summary: '回答清晰' } }),
  ])
  const service = new RecordingService({ sessions, tasks, ids: { next: () => 'unused' }, ai, profile, transcription: { async transcribe() { throw new Error('Copilot must not transcribe audio') } } })
  try {
    const transcript = '面试官: 解释事件循环\n\n候选人: 调用栈和任务队列'
    expect(await service.analyzeConversation(context, { sessionId: 'copilot-review', transcript, company: '示例', position: '工程师', meta: { copilot_session_id: 'live', prep_id: 'prep' } })).toEqual({ session_id: 'copilot-review', status: 'pending' })
    expect(queued).toMatchObject([{ type: 'copilot_review', user_id: 'user-a', task_id: 'copilot-review' }])
    await service.runAnalysisTask(queued[0]!)
    expectCurrentRecordingOnly(ai.calls[1]![1]!.content)
    const result = await sessions.get('copilot-review', 'user-a')
    expect(result).toMatchObject({ mode: 'copilot', status: 'reviewed', meta: { source_transcript: transcript, recording_mode: 'dual', copilot_session_id: 'live', prep_id: 'prep', company: '示例', position: '工程师' }, scores: [{ score: 8 }] })
    expect(result?.topic).toBeFalsy()
    expect(result?.review).toContain('调用栈和任务队列')
    expect(written).toEqual(['copilot'])
  } finally { sessions.close() }
})

test('failed Copilot enqueue removes the incomplete review so a retry leaves no orphan', async () => {
  const sessions = new BunInterviewSessionRepository(await databasePath()); sessions.initialize()
  const service = new RecordingService({ sessions, tasks: { async enqueue() { throw new Error('offline') }, async get() { return undefined } }, ids: { next: () => 'unused' }, ai: new Replies([]), profile: { async summary() { return '' }, async targetRole() { return '' }, async updateTargetRole() {} }, transcription: { async transcribe() { return '' } } })
  try {
    await expect(service.analyzeConversation(context, { sessionId: 'failed', transcript: '面试官: 问题\n候选人: 回答', meta: { copilot_session_id: 'live', prep_id: 'prep' } })).rejects.toThrow('offline')
    expect(await sessions.get('failed', 'user-a')).toBeUndefined()
  } finally { sessions.close() }
})

test('recovers a crash between saving a Copilot snapshot and queueing without creating a second session', async () => {
  const sessions = new BunInterviewSessionRepository(await databasePath()); sessions.initialize()
  const queued: TaskRecord[] = []
  const tasks: PersistentTaskDispatcher = { async enqueue(input) { const value = { ...task(input.taskId), type: input.type }; queued.push(value); return value }, async get(id) { return queued.find((task) => task.task_id === id) } }
  const service = new RecordingService({ sessions, tasks, ids: { next: () => 'unused' }, ai: new Replies([]), profile: { async summary() { return '' }, async targetRole() { return '' }, async updateTargetRole() {} }, transcription: { async transcribe() { return '' } } })
  try {
    await sessions.create({ sessionId: 'interrupted', userId: 'user-a', mode: 'copilot', meta: { source_transcript: '面试官: 问题\n候选人: 回答', recording_mode: 'dual' } })
    expect(await service.recoverConversation(context, 'interrupted')).toBeTrue()
    expect(await service.recoverConversation(context, 'interrupted')).toBeTrue()
    expect(await service.recoverConversation({ ...context, userId: 'user-b' }, 'interrupted')).toBeFalse()
    expect(queued).toHaveLength(1)
    expect(queued[0]?.type).toBe('copilot_review')
    expect(await sessions.get('interrupted', 'user-a')).toMatchObject({ status: 'reviewing' })
  } finally { sessions.close() }
})
