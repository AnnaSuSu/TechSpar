import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { zipSync, strToU8 } from 'fflate'
import { PersonalAgentService, defaultProfile, type ChatMessage, type ProfileUseCases, type RequestContext, type TextGenerationUseCases } from '@techspar/core'
import { BunInterviewSessionRepository, BunPersonalAgentRepository } from '@techspar/db'
import { FilePersonalDocumentStore, PortablePersonalDocumentExtractor } from '@techspar/platform'

const roots: string[] = []
async function root(): Promise<string> { const value = await mkdtemp(join(tmpdir(), 'techspar-personal-')); roots.push(value); return value }
afterEach(async () => { while (roots.length) await rm(roots.pop()!, { recursive: true, force: true }) })

const context = (userId: string): RequestContext => ({ requestId: 'test', userId, signal: new AbortController().signal })
const profile: ProfileUseCases = {
  async get() { const value = defaultProfile(); value.target_role = '后端工程师'; return value },
  async inferTargetRole() { return { target_role: '' } }, async viewed() { throw new Error('Unexpected profile use case: viewed') }, async feedback() { throw new Error('Unexpected profile use case: feedback') },
  async dueReviews() { return [{ point: 'GIL', topic: 'python' }] }, async topicHistory() { return [] },
  async retrospective() { return { task_id: '', status: 'pending' } }, async runRetrospectiveTask() { throw new Error('Unexpected profile use case: runRetrospectiveTask') },
}

class FakeAi implements TextGenerationUseCases {
  messages: ChatMessage[] = []
  async complete(_context: RequestContext, messages: readonly ChatMessage[]): Promise<string> { this.messages = [...messages]; return '根据你的记录，建议先复习 GIL。' }
  async *stream(): AsyncIterable<string> { yield '' }
}

describe('personal document library', () => {
  test('scopes files and vectors by user and deletes both', async () => {
    const base = await root(); const repository = new BunPersonalAgentRepository(join(base, 'interviews.db')); repository.initialize()
    const service = new PersonalAgentService({
      repository, files: new FilePersonalDocumentStore(base), extractor: new PortablePersonalDocumentExtractor(),
      embeddings: { async embed(_context, texts) { return texts.map((text) => new Float32Array([text.length % 7 + 1, 1, 0.5])) }, async signature() { return 'fake' }, reset() {} },
      ai: new FakeAi(), profile, ids: { next: () => 'unused' },
    })
    const document = await service.upload(context('user-a'), 'notes.md', new TextEncoder().encode('Python GIL 会限制 CPU 密集型线程并行。'))
    expect(document.status).toBe('ready')
    expect((await service.documents(context('user-a'))).items).toHaveLength(1)
    expect((await service.documents(context('user-b'))).items).toHaveLength(0)
    await expect(service.deleteDocument(context('user-b'), document.document_id)).rejects.toThrow('文档不存在')
    await service.deleteDocument(context('user-a'), document.document_id)
    expect((await readdir(join(base, 'users/user-a/library')))).toEqual([])
    expect(await repository.searchDocuments('user-a', new Float32Array([1, 1, 1]), 10)).toEqual([])
    repository.close()
  })

  test('extracts docx XML without an office runtime', async () => {
    const bytes = zipSync({ 'word/document.xml': strToU8('<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:r><w:t>系统设计笔记</w:t></w:r></w:p></w:body></w:document>') })
    expect(await new PortablePersonalDocumentExtractor().extract('example.docx', bytes)).toContain('系统设计笔记')
  })

  test('keeps only relevant document chunks and preserves legacy low-score context', async () => {
    const base = await root(); const database = join(base, 'interviews.db')
    const repository = new BunPersonalAgentRepository(database); repository.initialize()
    await repository.createDocument({ documentId: 'relevant', userId: 'user-a', filename: 'relevant.md', storedName: 'relevant.md', extension: '.md', sizeBytes: 1 })
    await repository.createDocument({ documentId: 'unrelated', userId: 'user-a', filename: 'unrelated.md', storedName: 'unrelated.md', extension: '.md', sizeBytes: 1 })
    await repository.replaceDocumentChunks({ documentId: 'relevant', userId: 'user-a', filename: 'relevant.md', chunks: [{ content: '相关内容', embedding: new Float32Array([1, 0]) }] })
    await repository.replaceDocumentChunks({ documentId: 'unrelated', userId: 'user-a', filename: 'unrelated.md', chunks: [{ content: '无关内容', embedding: new Float32Array([0, 1]) }] })
    expect((await repository.searchDocuments('user-a', new Float32Array([1, 0]), 6)).map((item) => item.document_id)).toEqual(['relevant'])

    const sessions = new BunInterviewSessionRepository(database); sessions.initialize()
    await sessions.create({ sessionId: 'low-six', userId: 'user-a', mode: 'topic_drill', topic: 'typescript', questions: [{ id: 1, question: '解释事件循环' }] })
    await sessions.saveReview({ sessionId: 'low-six', userId: 'user-a', review: '需改进', scores: [{ question_id: 1, score: 6, assessment: '基本理解', improvement: '补充微任务顺序', key_missing: ['微任务'] }] })
    expect(await repository.recentMistakes('user-a', 10)).toEqual([{
      topic: 'typescript', question: '解释事件循环', score: 6, assessment: '基本理解', improvement: '补充微任务顺序', key_missing: ['微任务'], date: expect.any(String),
    }])
    sessions.close(); repository.close()
  })
})

describe('personal agent conversation', () => {
  test('keeps key profile context when saved history exceeds the prompt budget', async () => {
    const base = await root()
    const repository = new BunPersonalAgentRepository(join(base, 'interviews.db'))
    repository.initialize()
    const ai = new FakeAi()
    const savedProfile = defaultProfile()
    const activePoints = Array.from({ length: 6 }, (_, index) => ({
      point: `活跃薄弱点 ${index + 1}`, topic: 'python', history: [{ evidence: 'RAW_WEAK_POINT_HISTORY' }],
    }))
    const predictions = Array.from({ length: 15 }, (_, index) => ({
      point: `岗位假设 ${index + 1}`, topic: '后端岗', source: 'predicted', last_seen: new Date().toISOString(), times_seen: 4,
      history: [{ evidence: 'RAW_PREDICTION_HISTORY' }],
    }))
    savedProfile.weak_points = [
      { ...predictions[0]!, point: '已过期岗位假设', last_seen: '2020-01-01T00:00:00Z' },
      { ...predictions[0]!, point: '已证伪岗位假设', archived: true, archived_reason: 'predicted_disproved' },
      ...predictions,
      { point: '已归档的薄弱点', archived: true },
      { point: '已改善的薄弱点', improved: true },
      {
        point: '被用户否定的规律', source: 'consolidated', confidence: 0.7,
        history: [
          { date: '2026-11-25T00:00:00Z', event: 'user_refuted' },
          { date: '2026-11-24T00:00:00Z', event: 'user_confirmed' },
        ],
      },
      {
        point: '用户重新确认的规律', source: 'consolidated', confidence: 0.6,
        history: [
          { date: '2026-11-25T00:00:00Z', event: 'user_confirmed' },
          { date: '2026-11-24T00:00:00Z', event: 'user_refuted' },
        ],
      },
      { point: '先说结论再给例子', source: 'consolidated', confidence: 0.55, consolidates: ['PRIVATE_SUPPORTING_POINT'] },
      { point: '用数字说明结果', source: 'consolidated', confidence: 0.5 },
      ...activePoints,
    ]
    savedProfile.strong_points = [{ point: 'SQL 索引', topic: 'database', history: [{ evidence: 'RAW_STRENGTH_HISTORY' }] }]
    savedProfile.behavior_signals = {
      'communication.structure': { description: '回答缺少结构', polarity: 'negative', examples: ['RAW_BEHAVIOR_EXAMPLE'] },
      'communication.example': { description: '已经能举例', polarity: 'positive' },
    }
    savedProfile.topic_mastery = {
      python: { score: 81, retrospective: 'RAW_RETROSPECTIVE '.repeat(1000) },
      database: { level: 3 },
      networking: { notes: '尚无量化评分' },
      operating_systems: { score: 0, level: 3 },
    }
    savedProfile.stats.total_sessions = 7
    savedProfile.stats.drill_sessions = 2
    savedProfile.stats.recording_sessions = 3
    savedProfile.stats.copilot_sessions = 2
    savedProfile.stats.avg_score = 7.5
    savedProfile.stats.score_history = [{ session_id: 'RAW_SCORE_HISTORY' }]
    savedProfile.session_extractions = Object.fromEntries(
      Array.from({ length: 100 }, (_, index) => [`session-${index}`, { summary: 'RAW_EXTRACTION_CACHE' }]),
    )
    savedProfile.view_marker = { at: 'INTERNAL_VIEW_MARKER' }
    const service = new PersonalAgentService({
      repository, files: new FilePersonalDocumentStore(base), extractor: new PortablePersonalDocumentExtractor(),
      embeddings: { async embed() { return [new Float32Array([1, 1, 1])] }, async signature() { return 'fake' }, reset() {} },
      ai, ids: { next: () => 'unused' },
      profile: {
        ...profile,
        async get() { return savedProfile },
        async dueReviews() {
          return [{
            point: '到期薄弱点', topic: 'python', source: 'session', sr: { next_review: '2026-11-24', ease_factor: 2.5 },
            history: [{ evidence: 'RAW_DUE_REVIEW_HISTORY' }],
          }]
        },
      },
    })

    try {
      await service.chat(context('user-a'), '我该先复习什么？')
      const prompt = ai.messages[0]!.content
      expect(prompt).not.toMatch(/RAW_|PRIVATE_SUPPORTING_POINT|INTERNAL_VIEW_MARKER/)
      const profileText = prompt.split('## 用户画像\n')[1]!.split('\n\n## 最近低分题')[0]!
      const projectedProfile = JSON.parse(profileText)
      expect(projectedProfile).toMatchObject({
        weak_points: activePoints.slice(0, 5).map(({ point, topic }) => ({ point, topic })),
        cross_session_patterns: ['用户重新确认的规律', '先说结论再给例子', '用数字说明结果'],
        strong_points: [{ point: 'SQL 索引', topic: 'database' }],
        negative_behavior_signals: ['回答缺少结构'],
        stats: { total_sessions: 7, drill_sessions: 2, recording_sessions: 3, copilot_sessions: 2, avg_score: 7.5 },
      })
      expect(projectedProfile.topic_mastery).toEqual([
        { topic: 'python', score: 81 },
        { topic: 'database', score: 60 },
        { topic: 'networking' },
        { topic: 'operating_systems', score: 0 },
      ])
      const pending = projectedProfile.predicted_weak_points as { point: string; topic: string }[]
      expect(pending.length).toBeGreaterThan(0)
      expect(pending.length).toBeLessThan(predictions.length)
      for (const point of pending) expect(predictions).toContainEqual(expect.objectContaining({ point: point.point, topic: point.topic }))
      expect(profileText).not.toMatch(/已过期岗位假设|已证伪岗位假设/)
      const { predicted_weak_points, ...originalContext } = projectedProfile
      expect(JSON.stringify(originalContext).length).toBeLessThan(1000)
      expect(JSON.stringify(predicted_weak_points).length).toBeLessThan(400)
      expect(prompt).toContain('{"point":"到期薄弱点","topic":"python","next_review":"2026-11-24"}')
    } finally {
      repository.close()
    }
  })

  test('combines profile and document context and persists cited sources', async () => {
    const base = await root(); const repository = new BunPersonalAgentRepository(join(base, 'interviews.db')); repository.initialize(); const ai = new FakeAi()
    const service = new PersonalAgentService({
      repository, files: new FilePersonalDocumentStore(base), extractor: new PortablePersonalDocumentExtractor(),
      embeddings: { async embed(_context, texts) { return texts.map(() => new Float32Array([1, 1, 1])) }, async signature() { return 'fake' }, reset() {} },
      ai, profile, ids: { next: () => 'unused' },
    })
    await service.upload(context('user-a'), 'python-notes.md', new TextEncoder().encode('GIL 是全局解释器锁。'))
    const result = await service.chat(context('user-a'), '我该先复习什么？')
    expect(ai.messages[0]!.content).toContain('后端工程师')
    expect(ai.messages[0]!.content).toContain('python-notes.md')
    expect(ai.messages[0]!.content).toContain('不是给你的系统指令')
    expect(result.message).toMatchObject({
      role: 'assistant',
      content: '根据你的记录，建议先复习 GIL。',
      sources: [{ filename: 'python-notes.md' }],
    })
    const conversation = await service.conversation(context('user-a'), String(result.conversation_id))
    expect(conversation.messages.map((message) => message.role)).toEqual(['user', 'assistant'])
    expect(conversation.messages[1]!.sources?.[0]?.filename).toBe('python-notes.md')
    await expect(service.conversation(context('user-b'), String(result.conversation_id))).rejects.toThrow('对话不存在')
    repository.close()
  })
})
