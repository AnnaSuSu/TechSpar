import { afterEach, describe, expect, setSystemTime, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  ProfileService,
  defaultProfile,
  mergeProfiles,
  sm2Update,
  type CandidateProfile,
  type ChatMessage,
  type InterviewSession,
  type ProfileDependencies,
  type RequestContext,
  type TextGenerationUseCases,
  type TopicMap,
} from '@techspar/core'
import { BunInterviewSessionRepository, BunKnowledgeVectorRepository } from '@techspar/db'
import { FileCandidateProfileRepository } from '@techspar/platform'

const directories: string[] = []
async function directory(): Promise<string> { const path = await mkdtemp(join(tmpdir(), 'techspar-profile-')); directories.push(path); return path }
afterEach(async () => { while (directories.length) await rm(directories.pop()!, { recursive: true, force: true }) })

const context: RequestContext = { requestId: 'test', userId: 'user-a', signal: new AbortController().signal }

class ReplyAi implements TextGenerationUseCases {
  constructor(private readonly replies: string[]) {}
  async complete(_context: RequestContext, _messages: readonly ChatMessage[]): Promise<string> {
    const reply = this.replies.shift(); if (reply === undefined) throw new Error('Unexpected LLM call'); return reply
  }
  async *stream(): AsyncIterable<string> {}
}

function embedding(text: string): Float32Array {
  if (/GIL|全局解释器锁|记忆检索|python 面试/.test(text)) return Float32Array.from([1, 0, 0, 0, 0, 0])
  if (/事务/.test(text)) return Float32Array.from([0, 1, 0, 0, 0, 0])
  if (/索引/.test(text)) return Float32Array.from([0, 0, 1, 0, 0, 0])
  if (/缓存/.test(text)) return Float32Array.from([0, 0, 0, 1, 0, 0])
  if (/网络/.test(text)) return Float32Array.from([0, 0, 0, 0, 1, 0])
  return Float32Array.from([0, 0, 0, 0, 0, 1])
}

async function fixture(replies: string[], topics: TopicMap = {}) {
  const root = await directory()
  const path = join(root, 'techspar.db')
  const repository = new FileCandidateProfileRepository(root)
  const sessions = new BunInterviewSessionRepository(path); sessions.initialize()
  const vectors = new BunKnowledgeVectorRepository(path); vectors.initialize()
  const ai = new ReplyAi(replies)
  const embeddingInputs: string[][] = []
  const embeddings = { async embed(_context: RequestContext, texts: readonly string[]) { embeddingInputs.push([...texts]); return texts.map(embedding) }, async signature() { return 'test' }, reset() {} }
  const tasks: ProfileDependencies['tasks'] = {
    async enqueue(input) { return { task_id: input.taskId, user_id: input.userId, type: input.type, status: 'pending', payload: input.payload, result: null, error: null, attempts: 0, created_at: '', updated_at: '' } },
    async get() { return undefined },
  }
  const resume: ProfileDependencies['resume'] = { async status() { return { has_resume: false } }, async file() { throw new Error() }, async upload() { throw new Error() }, async delete() { throw new Error() }, async text() { return '' }, async parse() { throw new Error() }, async transcribe() { throw new Error() } }
  const knowledgeStore: ProfileDependencies['knowledgeStore'] = { async loadTopics() { return topics }, async saveTopics() {}, async ensureTopic() {}, async listCore() { return [] }, async writeCore() {}, async deleteCore() { return false }, async readHighFrequency() { return '' }, async writeHighFrequency() {} }
  const service = new ProfileService({ repository, sessions, tasks, ai, embeddings, vectors, resume, knowledgeStore })
  return { service, repository, sessions, vectors, embeddings, embeddingInputs, knowledgeStore, path }
}

function reviewedSession(input: Partial<InterviewSession> = {}): InterviewSession {
  return {
    session_id: 'session-1', mode: 'topic_drill', topic: 'python', meta: {}, questions: [{ id: 1, question: '解释 GIL', focus_area: 'GIL 核心机制', difficulty: 4 }],
    transcript: [{ role: 'assistant', content: '解释 GIL' }, { role: 'user', content: '暂时说不清' }], scores: [{ question_id: 1, score: 3, difficulty: 4, weak_point: '全局解释器锁原理不清' }],
    weak_points: [], overall: { avg_score: 3 }, reference_answers: {}, review: '需要理解原理', status: 'reviewed', review_error: null, user_id: 'user-a', created_at: '', updated_at: '',
    ...input,
  }
}

describe('profile persistence', () => {
  for (const soloDay of [1, 2]) test(`merging three archives cannot replace the invalidated solo praise on day ${soloDay}`, async () => {
    const point = { point: 'GIL 机制', topic: 'python', source: 'session', improved: false }
    const extraction = JSON.stringify({ session_summary: '复盘', weak_points: [], strong_points: [point], behavior_signals: [] })
    const initial = defaultProfile(); initial.weak_points = [point]
    const date = (day: number) => `2020-04-0${day}T12:00:00.000Z`
    const resume = (day: number, id: string) => reviewedSession({ session_id: id, mode: 'resume', topic: null, created_at: date(day), questions: [], scores: [] })
    const oldSolo = reviewedSession({
      session_id: 'solo', mode: 'recording', topic: null, created_at: date(soloDay), meta: { recording_mode: 'solo' },
      questions: [], scores: [{ question_id: 1, score: 7 }], overall: { avg_score: 7 },
    })
    const linkedSolo = { ...oldSolo, overall: { ...oldSolo.overall, topics_covered: [{ id: 1, topic: point.point, score: 7 }] } }
    async function train(profile: CandidateProfile, sessions: InterviewSession[]) {
      const device = await fixture(sessions.map(() => extraction))
      try {
        await device.repository.save('user-a', profile)
        for (const session of sessions) await device.service.afterReview({ userId: 'user-a', session })
        return await device.repository.load('user-a')
      } finally { device.sessions.close(); device.vectors.close() }
    }
    const legacy = await train(initial, soloDay === 1 ? [oldSolo, resume(3, 'first')] : [resume(1, 'first'), oldSolo])
    const scored = await train(initial, [linkedSolo])
    const independent = await train(initial, [resume(soloDay === 1 ? 2 : 3, 'independent')])
    expect(legacy.weak_points[0]!.improved).toBeTrue()
    const orders = [
      [legacy, scored, independent], [legacy, independent, scored], [scored, legacy, independent],
      [scored, independent, legacy], [independent, legacy, scored], [independent, scored, legacy],
    ]
    for (const order of orders) {
      const legacyOrder = structuredClone(order)
      for (const profile of legacyOrder) {
        for (const entry of profile.weak_points[0]!.history as Record<string, unknown>[]) delete entry.supported_by
      }
      for (const sources of [order, legacyOrder]) {
        const merged = sources.reduce(mergeProfiles)
        expect(merged.weak_points[0]!.improved).toBeFalse()
        expect(sources.reduce(mergeProfiles, merged).weak_points[0]!.improved).toBeFalse()
      }
    }
    const retrained = await train(orders[0]!.reduce(mergeProfiles), [resume(4, 'fresh')])
    expect(retrained.weak_points[0]).toMatchObject({ improved: true, improved_at: date(4) })
    expect(mergeProfiles(retrained, scored).weak_points[0]).toMatchObject({ improved: true, improved_at: date(4) })
    // This device actually saw both eligible resume sessions, even when its
    // immediate predecessor was the recording later found to have a score.
    const trainedTogether = await train(legacy, [resume(4, 'same-device')])
    expect(mergeProfiles(trainedTogether, scored).weak_points[0]).toMatchObject({ improved: true, improved_at: date(4) })
  })

  test('a standalone legacy archive preserves a praise improvement earned independently of a conflicting score', () => {
    const archive = defaultProfile()
    const improvedAt = '2020-04-04T12:00:00.000Z'
    archive.weak_points = [{ point: 'GIL', improved: true, improved_at: improvedAt, history: [
      { event: 'positive_evidence', date: '2020-04-01', session_id: 'valid-first' },
      { event: 'positive_evidence', date: '2020-04-03', session_id: 'solo' },
      { event: 'reviewed', date: '2020-04-03', session_id: 'solo', score: 7 },
      { event: 'positive_evidence', date: improvedAt, session_id: 'valid-last' },
      { event: 'improved', date: improvedAt, session_id: 'valid-last' },
    ] }]
    for (const merged of [mergeProfiles(defaultProfile(), archive), mergeProfiles(archive, archive)]) {
      expect(merged.weak_points[0]).toMatchObject({ improved: true, improved_at: improvedAt })
      expect(mergeProfiles(merged, archive).weak_points[0]).toMatchObject({ improved: true, improved_at: improvedAt })
    }
  })

  test('atomically replaces profile.json with compatible defaults', async () => {
    const root = await directory()
    const repository = new FileCandidateProfileRepository(root)
    const profile = defaultProfile(); profile.name = 'A'; profile.topic_mastery.python = { score: 72 }
    await repository.save('user-a', profile)
    expect(await repository.load('user-a')).toMatchObject({ name: 'A', topic_mastery: { python: { score: 72 } } })
    expect(JSON.parse(await readFile(join(root, 'users/user-a/profile/profile.json'), 'utf8'))).toMatchObject({ name: 'A' })
  })

  test('keeps the existing file and cleans temporary files on serialization failure', async () => {
    const root = await directory()
    const repository = new FileCandidateProfileRepository(root)
    const profile = defaultProfile(); profile.name = 'before'; await repository.save('user-a', profile)
    const invalid = { ...profile, invalid: 1n } as unknown as CandidateProfile
    await expect(repository.save('user-a', invalid)).rejects.toThrow()
    expect((await repository.load('user-a')).name).toBe('before')
    expect((await readdir(join(root, 'users/user-a/profile'))).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  test('serializes concurrent read-modify-write updates per user', async () => {
    const root = await directory()
    const repository = new FileCandidateProfileRepository(root)
    await Promise.all(Array.from({ length: 20 }, () => repository.update('user-a', async (profile) => {
      const value = profile.stats.total_sessions
      await new Promise((resolve) => setTimeout(resolve, 1))
      profile.stats.total_sessions = value + 1
    })))
    expect((await repository.load('user-a')).stats.total_sessions).toBe(20)
  })
})

describe('spaced repetition', () => {
  test('keeps the Python SM-2 thresholds and intervals', () => {
    const today = new Date('2026-08-19T00:00:00Z')
    const first = sm2Update({}, 7, today)
    const second = sm2Update(first, 8, today)
    const failed = sm2Update(second, 4, today)
    expect(first).toMatchObject({ interval_days: 1, repetitions: 1, next_review: '2026-08-20' })
    expect(second).toMatchObject({ interval_days: 3, repetitions: 2, next_review: '2026-08-22' })
    expect(failed).toMatchObject({ interval_days: 1, repetitions: 0 })
  })
})

describe('weak-point improvement evidence', () => {
  const weakness = { point: 'GIL 机制', topic: 'python', source: 'session', improved: false }
  const praise = { point: 'GIL 解释清楚', topic: '综合' }
  function extraction(strongPoints: typeof praise[] = [], weakPoints: typeof praise[] = []) {
    return JSON.stringify({ session_summary: '本次复盘', weak_points: weakPoints, strong_points: strongPoints, behavior_signals: [] })
  }
  function resume(sessionId: string) {
    return reviewedSession({ session_id: sessionId, mode: 'resume', topic: null, questions: [], scores: [] })
  }
  function pointHistory(point: CandidateProfile['weak_points'][number]) {
    return (point.history ?? []) as Array<Record<string, unknown>>
  }

  test('a fixed-topic extraction and high score update the same point across duplicate domain names', async () => {
    const point = '并发控制'
    const other = { point, topic: 'database', improved: true }
    const current = { point, topic: 'python', improved: false }
    const { service, repository, sessions, vectors } = await fixture([extraction([], [current])])
    const initial = defaultProfile()
    initial.weak_points = [other, current]
    try {
      await repository.save('user-a', initial)
      await service.afterReview({ userId: 'user-a', session: reviewedSession({
        questions: [{ id: 1, question: '如何处理并发？', focus_area: point }], scores: [{ question_id: 1, score: 9 }],
      }) })
      const stored = (await repository.load('user-a')).weak_points
      expect(stored).toHaveLength(2)
      expect(stored[0]).toEqual(other)
      expect(stored[1]).toMatchObject({ improved: false, sr: { last_score: 9 }, history: [
        expect.objectContaining({ event: 'reviewed', negative_evidence: true }),
      ] })
    } finally { sessions.close(); vectors.close() }
  })

  for (const legacy of [false, true]) {
    test.each([[9, 4], [4, 9]])(`fixed-topic scores %i and %i retain the lowest score (legacy label: ${legacy})`, async (first, second) => {
      const extracted = { point: 'GIL 机制', topic: 'Python 解释器' }
      const topics = { python: { name: extracted.topic, dir: 'python', icon: '' } }
      const { service, repository, sessions, vectors } = await fixture([extraction([], [extracted])], topics)
      const initial = defaultProfile()
      if (legacy) initial.weak_points = [{ ...extracted, times_seen: 3, source: 'session', improved: false }]
      try {
        await repository.save('user-a', initial)
        await service.afterReview({ userId: 'user-a', session: reviewedSession({
          questions: [1, 2].map(id => ({ id, question: '解释 GIL', focus_area: extracted.point })),
          scores: [{ question_id: 1, score: first }, { question_id: 2, score: second }],
        }) })
        const points = (await repository.load('user-a')).weak_points
        expect(points).toHaveLength(1)
        expect(points[0]).toMatchObject({
          topic: legacy ? extracted.topic : 'python', times_seen: legacy ? 4 : 1, improved: false,
          sr: { last_score: 4, repetitions: 0 }, history: [expect.objectContaining({ event: 'reviewed', score: 4 })],
        })
      } finally { sessions.close(); vectors.close() }
    })
  }

  test.each(['postgres', 'PostgreSQL', '关系数据库', '自定义旧标签'])('an extracted label %s cannot claim an unrelated or ambiguous observation', async label => {
    const topics = {
      mysql: { name: '关系数据库', dir: 'mysql', icon: '' },
      postgres: { name: 'PostgreSQL', dir: '关系数据库', icon: '' },
    }
    const other = { point: '事务隔离', topic: label, improved: true }
    const { service, repository, sessions, vectors } = await fixture([extraction([], [other])], topics)
    const initial = defaultProfile()
    initial.weak_points = [other]
    try {
      await repository.save('user-a', initial)
      await service.afterReview({ userId: 'user-a', session: reviewedSession({ topic: 'mysql',
        questions: [{ id: 1, question: other.point }], scores: [{ question_id: 1, score: 4 }],
      }) })
      const points = (await repository.load('user-a')).weak_points
      expect(points).toHaveLength(2)
      expect(points[0]).toEqual(other)
      expect(points[1]).toMatchObject({ topic: 'mysql', improved: false, sr: { last_score: 4 } })
    } finally { sessions.close(); vectors.close() }
  })

  test.each(['Python 解释器', 'python_materials'])('a score alone updates a point stored under the unique catalogue label %s', async label => {
    const topics = { python: { name: 'Python 解释器', dir: 'python_materials', icon: '' } }
    const { service, repository, sessions, vectors } = await fixture([extraction()], topics)
    const initial = defaultProfile()
    initial.weak_points = [{ ...weakness, topic: label }]
    try {
      await repository.save('user-a', initial)
      await service.afterReview({ userId: 'user-a', session: reviewedSession({ scores: [{ question_id: 1, score: 9 }] }) })
      const points = (await repository.load('user-a')).weak_points
      expect(points).toHaveLength(1)
      expect(points[0]).toMatchObject({ topic: label, improved: true, sr: { last_score: 9 } })
    } finally { sessions.close(); vectors.close() }
  })

  for (const pathway of ['weak', 'strong', 'score', 'dual', 'solo'] as const) {
    test.each(['PostgreSQL', '综合', '未知领域'])(`cross-domain same-name ${pathway} evidence resolves independently of array order (%s)`, async domain => {
      const topics = { mysql: { name: 'MySQL', dir: 'mysql', icon: '' }, postgres: { name: 'PostgreSQL', dir: 'pg_materials', icon: '' } }
      const point = '事务隔离'
      const hinted = domain === 'PostgreSQL'
      const fact = { point, topic: domain }
      const reply = extraction(pathway === 'strong' ? [fact] : [], pathway === 'weak' ? [fact] : [])
      for (const order of [['mysql', 'postgres'], ['postgres', 'mysql']]) {
        const { service, repository, sessions, vectors } = await fixture([reply, reply], topics)
        const profile = defaultProfile()
        profile.weak_points = order.map(topic => ({ point, topic, improved: pathway === 'weak' }))
        try {
          await repository.save('user-a', profile)
          for (let i = 0; i < (pathway === 'strong' ? 2 : 1); i++) {
            const session = resume('domain-' + i)
            if (pathway === 'score' || pathway === 'dual') {
              session.mode = pathway === 'dual' ? 'recording' : 'jd_prep'
              session.questions = [{ id: 1, question: point, ...(pathway === 'dual' && { topic: domain }) }]
              session.scores = [{ question_id: 1, score: 9, ...(pathway === 'score' && { weak_point: fact }) }]
            } else if (pathway === 'solo') {
              session.mode = 'recording'
              session.meta = { recording_mode: 'solo' }
              session.scores = [{ question_id: 1, score: 9 }]
              session.overall = { topics_covered: [{ id: 1, topic: point, score: 9, domain }] }
            }
            await service.afterReview({ userId: 'user-a', session })
          }
          const stored = (await repository.load('user-a')).weak_points
          expect(stored).toHaveLength(2)
          expect(stored.filter(p => pointHistory(p).length).map(p => p.topic)).toEqual(hinted ? ['postgres'] : [])
          if (hinted) expect(stored.find(p => p.topic === 'postgres')!.improved).toBe(pathway !== 'weak')
        } finally { sessions.close(); vectors.close() }
      }
    })
  }

  test.each(['综合', '面试总结'])('an unrelated observation labelled %s does not block a unique cross-domain strength', async label => {
    const point = '事务隔离'
    const praise = extraction([{ point, topic: label }])
    const { service, repository, sessions, vectors } = await fixture([praise, praise])
    const initial = defaultProfile()
    initial.weak_points = [{ point, topic: 'mysql', improved: false }, { point: '网络故障', topic: label, improved: false }]
    try {
      await repository.save('user-a', initial)
      for (const id of ['one', 'two']) await service.afterReview({ userId: 'user-a', session: resume(id) })
      const stored = (await repository.load('user-a')).weak_points
      expect(stored[0]?.improved).toBeTrue()
      expect(stored[1]).toEqual(initial.weak_points[1]!)
    } finally { sessions.close(); vectors.close() }
  })

  test('the exact stored topic distinguishes same-name observations without a catalogue', async () => {
    const point = '事务隔离'
    const { service, repository, sessions, vectors } = await fixture([extraction([], [{ point, topic: 'postgres' }])])
    const initial = defaultProfile()
    initial.weak_points = ['mysql', 'postgres'].map(topic => ({ point, topic, improved: true }))
    try {
      await repository.save('user-a', initial)
      await service.afterReview({ userId: 'user-a', session: resume('postgres') })
      expect((await repository.load('user-a')).weak_points.map(p => p.improved)).toEqual([true, false])
    } finally { sessions.close(); vectors.close() }
  })

  test('a scored question can use a unique name explicitly associated with a domain in the same review', async () => {
    const fact = { point: '事务隔离的可见性判断', topic: 'postgres' }
    const { service, repository, sessions, vectors } = await fixture([extraction([], [fact])])
    const initial = defaultProfile()
    initial.weak_points = ['mysql', 'postgres'].map(topic => ({ point: '事务隔离', topic }))
    try {
      await repository.save('user-a', initial)
      await service.afterReview({ userId: 'user-a', session: reviewedSession({ mode: 'jd_prep', topic: null,
        questions: [{ id: 1, question: fact.point }], scores: [{ question_id: 1, score: 4 }], overall: { avg_score: 8 },
      }) })
      const [mysql, postgres] = (await repository.load('user-a')).weak_points
      expect(mysql).toEqual(initial.weak_points[0]!)
      expect(postgres?.sr?.last_score).toBe(4)
    } finally { sessions.close(); vectors.close() }
  })

  test.each(['score', 'weak', 'two jobs', 'in-domain observed'])('a domain hint preserves unambiguous job prediction matches: %s', async scenario => {
    const point = '事务隔离'
    const fact = { point, topic: 'postgres' }
    const topics = { postgres: { name: 'PostgreSQL', dir: 'postgres', icon: '' }, mysql: { name: 'MySQL', dir: 'mysql', icon: '' } }
    const { service, repository, sessions, vectors } = await fixture([extraction([], scenario === 'weak' ? [fact] : [])], topics)
    const initial = defaultProfile()
    initial.weak_points = [{ point, topic: 'mysql', improved: false }, { point, topic: '开发工程师', source: 'predicted', improved: scenario === 'weak' }]
    if (scenario === 'two jobs') initial.weak_points.push({ point, topic: '数据工程师', source: 'predicted' })
    if (scenario === 'in-domain observed') initial.weak_points.push({ point, topic: 'postgres', source: 'session' })
    try {
      await repository.save('user-a', initial)
      const session = resume('job-review')
      if (scenario !== 'weak') {
        session.mode = 'jd_prep'
        session.questions = [{ id: 1, question: point, topic: 'postgres' }]
        session.scores = [{ question_id: 1, score: 9 }]
      }
      await service.afterReview({ userId: 'user-a', session })
      const stored = (await repository.load('user-a')).weak_points
      expect(stored).toHaveLength(initial.weak_points.length)
      const changed = stored.filter(p => pointHistory(p).length)
      if (scenario === 'two jobs') expect(changed).toBeEmpty()
      else if (scenario === 'in-domain observed') {
        expect(changed).toHaveLength(2)
        expect(changed).toContainEqual(expect.objectContaining({ topic: 'postgres', source: 'session', improved: true }))
        expect(changed).toContainEqual(expect.objectContaining({ topic: '开发工程师', source: 'predicted', archived_reason: 'predicted_disproved' }))
      } else {
        expect(changed).toHaveLength(1)
        if (scenario === 'weak') expect(changed[0]).toMatchObject({ topic: 'postgres', improved: false, source: 'observed', times_seen: 1 })
        if (scenario === 'score') expect(changed[0]).toMatchObject({ topic: '开发工程师', source: 'predicted', archived_reason: 'predicted_disproved' })
      }
    } finally { sessions.close(); vectors.close() }
  })

  function onDay(day: number, session: InterviewSession): InterviewSession {
    const date = `2020-04-0${day}T12:00:00.000Z`
    return { ...session, created_at: date, updated_at: date }
  }

  test.each([
    ['jd_prep', '2020-04-03T04:00:00.000Z'],
    ['recording', '2020-04-01T12:00:00.000Z'],
  ] as const)('%s dates the evidence from the saved session when profile sync runs later', async (mode, expected) => {
    const { service, repository, sessions, vectors } = await fixture([extraction()])
    const initial = defaultProfile(); initial.weak_points = [weakness]
    try {
      await repository.save('user-a', initial)
      await service.afterReview({ userId: 'user-a', session: reviewedSession({
        mode, topic: null, created_at: '2020-04-01 12:00:00', updated_at: '2020-04-06T00:00:00Z',
        transcript: [{ role: 'user', content: '解释 GIL', time: '2020-04-03T12:00:00+08:00' }],
        scores: [{ question_id: 1, score: 9 }],
      }) })
      const point = (await repository.load('user-a')).weak_points[0]!
      expect(point.improved_at).toBe(expected)
      expect(pointHistory(point)).toContainEqual(expect.objectContaining({ event: 'reviewed', date: expected }))
    } finally { sessions.close(); vectors.close() }
  })

  for (const { scores, extracted } of [
    { scores: [4, 9], extracted: false }, { scores: [9, 4], extracted: false },
    { scores: [4, 9], extracted: true }, { scores: [9, 4], extracted: true },
    { scores: [9], extracted: true },
  ]) test(`negative evidence wins once: scores ${scores}, extracted ${extracted}`, async () => {
    const { service, repository, sessions, vectors } = await fixture([extraction([praise], extracted ? [weakness] : [])])
    const initial = defaultProfile()
    initial.weak_points = [{ ...weakness, improved: true }]
    try {
      await repository.save('user-a', initial)
      await service.afterReview({ userId: 'user-a', session: reviewedSession({
        questions: scores.map((_, id) => ({ id, question: '解释 GIL' })),
        scores: scores.map((score, id) => ({ question_id: id, score })),
      }) })
      const [point] = (await repository.load('user-a')).weak_points
      expect(point!.improved).toBeFalse()
      expect(point!.sr?.last_score).toBe(Math.min(...scores))
      const transitions = pointHistory(point!).map(item => item.event).filter(event => event === 'improved' || event === 'regressed')
      expect(transitions).toEqual(['regressed'])
      expect(pointHistory(point!).filter(item => item.event === 'positive_evidence')).toBeEmpty()
      expect(pointHistory(point!)).toContainEqual(expect.objectContaining({ session_id: 'session-1' }))
    } finally { sessions.close(); vectors.close() }
  })

  test('only two distinct unscored sessions improve a knowledge point, regardless of extraction topic', async () => {
    const drillPraise = { ...praise, topic: 'python' }
    const { service, repository, sessions, vectors } = await fixture([
      extraction([drillPraise]), extraction([drillPraise]), extraction([praise, praise]), extraction([praise]),
    ])
    const initial = defaultProfile()
    initial.weak_points = [{ ...weakness, axis: 'performance' }, weakness]
    try {
      await repository.save('user-a', initial)
      await service.afterReview({ userId: 'user-a', session: reviewedSession({ scores: [{ question_id: 1, score: 7 }] }) })
      // Even an 8 cannot improve GIL when the only scored question concerns another skill.
      await service.afterReview({ userId: 'user-a', session: reviewedSession({
        session_id: 'different-skill', questions: [{ id: 1, question: '解释事务' }], scores: [{ question_id: 1, score: 8 }],
      }) })
      const first = resume('resume-one')
      await service.afterReview({ userId: 'user-a', session: first })
      await service.afterReview({ userId: 'user-a', session: first })
      const [performance, knowledge] = (await repository.load('user-a')).weak_points
      expect(knowledge).toMatchObject({ improved: false, sr: { last_score: 7 } })
      expect(pointHistory(knowledge!).filter(item => item.event === 'positive_evidence')).toEqual([
        expect.objectContaining({ session_id: first.session_id }),
      ])
      expect(pointHistory(performance!)).toBeEmpty()

      // Old solo recordings kept topic scores without their associated text.
      await service.afterReview({ userId: 'user-a', session: reviewedSession({
        session_id: 'legacy-solo', mode: 'recording', topic: null, meta: { recording_mode: 'solo' },
        questions: [], scores: [{ question_id: 1, score: 4 }], overall: { avg_score: 4 },
      }) })
      const points = (await repository.load('user-a')).weak_points
      expect(points.map(point => point.improved)).toEqual([false, true])
      expect(pointHistory(points[1]!).filter(item => item.event === 'positive_evidence').map(item => item.session_id))
        .toEqual(['resume-one', 'legacy-solo'])
    } finally { sessions.close(); vectors.close() }
  })

  for (const negative of ['low score', 'extracted weakness']) test(`${negative} clears earlier positives even on a pending point after archive merge`, async () => {
    const { service, repository, sessions, vectors } = await fixture([
      extraction([praise], negative === 'extracted weakness' ? [weakness] : []),
      extraction([praise]), extraction([praise]),
    ])
    const initial = defaultProfile()
    initial.weak_points = [weakness]
    try {
      await repository.save('user-a', initial)
      const session = negative === 'low score' ? reviewedSession({ scores: [{ question_id: 1, score: 4 }] }) : resume('negative')
      await service.afterReview({ userId: 'user-a', session })
      const older = defaultProfile()
      older.weak_points = [{ ...weakness, history: [{ date: '2020-01-01T00:00:00Z', event: 'positive_evidence', session_id: 'old-resume' }] }]
      await repository.save('user-a', mergeProfiles(await repository.load('user-a'), older))

      await service.afterReview({ userId: 'user-a', session: resume('after-negative-1') })
      expect((await repository.load('user-a')).weak_points[0]?.improved).toBeFalse()
      await service.afterReview({ userId: 'user-a', session: resume('after-negative-2') })
      expect((await repository.load('user-a')).weak_points[0]?.improved).toBeTrue()
    } finally { sessions.close(); vectors.close() }
  })

  test('restored evidence only counts when a new unscored session supports that same point', async () => {
    const { service, repository, sessions, vectors } = await fixture([extraction([praise]), extraction(), extraction([praise])])
    const initial = defaultProfile()
    initial.weak_points = [{ ...weakness, history: [
      { date: '2020-03-01T00:00:00Z', event: 'positive_evidence', session_id: 'restored-a' },
      { date: '2020-03-02T00:00:00Z', event: 'positive_evidence', session_id: 'restored-b' },
    ] }]
    try {
      await repository.save('user-a', initial)
      // Profiles can retain per-point history after the extraction cache has been trimmed.
      await service.afterReview({ userId: 'user-a', session: resume('restored-a') })
      await service.afterReview({ userId: 'user-a', session: resume('unrelated') })
      const [point] = (await repository.load('user-a')).weak_points
      expect(point!.improved).toBeFalse()
      expect(pointHistory(point!).filter(item => item.event === 'positive_evidence')).toHaveLength(2)
      await service.afterReview({ userId: 'user-a', session: resume('new-evidence') })
      expect((await repository.load('user-a')).weak_points[0]?.improved).toBeTrue()
    } finally { sessions.close(); vectors.close() }
  })

  test('a second archive copy of one negative session cannot reset the count twice', async () => {
    const { service, repository, sessions, vectors } = await fixture([extraction([praise])])
    const local = defaultProfile()
    const archive = defaultProfile()
    const negative = { event: 'reviewed', session_id: 'low-score', score: 4, negative_evidence: true }
    local.weak_points = [{ ...weakness, history: [
      { ...negative, date: '2020-03-01T00:00:00Z' },
      { event: 'positive_evidence', session_id: 'resume-one', date: '2020-03-02T00:00:00Z' },
    ] }]
    archive.weak_points = [{ ...weakness, history: [{ ...negative, date: '2020-03-03T00:00:00Z' }] }]
    try {
      await repository.save('user-a', mergeProfiles(local, archive))
      await service.afterReview({ userId: 'user-a', session: resume('resume-two') })
      expect((await repository.load('user-a')).weak_points[0]?.improved).toBeTrue()
    } finally { sessions.close(); vectors.close() }
  })

  for (const legacy of [{ event: 'regressed' }, { event: 'reviewed', score: 4 }]) test(`legacy ${legacy.event} and conflicting imported evidence reset positives`, async () => {
    const { service, repository, sessions, vectors } = await fixture([extraction([praise]), extraction([praise])])
    const initial = defaultProfile()
    initial.weak_points = [{ ...weakness, history: [
      { event: 'reviewed', session_id: 'conflict', date: '2020-03-01T00:00:00Z', negative_evidence: true },
      { event: 'positive_evidence', session_id: 'old-positive', date: '2020-03-02T00:00:00Z' },
      { ...legacy, date: '2020-03-03T00:00:00Z' },
      { event: 'positive_evidence', session_id: 'conflict', date: '2020-03-04T00:00:00Z' },
    ] }]
    try {
      await repository.save('user-a', initial)
      await service.afterReview({ userId: 'user-a', session: resume('first-new-positive') })
      expect((await repository.load('user-a')).weak_points[0]?.improved).toBeFalse()
      await service.afterReview({ userId: 'user-a', session: resume('second-new-positive') })
      expect((await repository.load('user-a')).weak_points[0]?.improved).toBeTrue()
    } finally { sessions.close(); vectors.close() }
  })

  test('delayed praise from before a reset does not advance the new streak', async () => {
    const { service, repository, sessions, vectors } = await fixture([
      extraction([], [weakness]), extraction([praise]), extraction([praise]), extraction([praise]),
    ])
    const initial = defaultProfile(); initial.weak_points = [weakness]
    try {
      await repository.save('user-a', initial)
      for (const day of [2, 3, 1]) {
        await service.afterReview({ userId: 'user-a', session: onDay(day, resume(`day-${day}`)) })
      }
      expect((await repository.load('user-a')).weak_points[0]?.improved).toBeFalse()
      await service.afterReview({ userId: 'user-a', session: onDay(4, resume('day-4')) })
      expect((await repository.load('user-a')).weak_points[0]?.improved).toBeTrue()
    } finally { sessions.close(); vectors.close() }
  })

  test('a delayed negative review preserves a later scored improvement', async () => {
    const { service, repository, sessions, vectors } = await fixture([extraction(), extraction([], [weakness])])
    const initial = defaultProfile(); initial.weak_points = [weakness]
    try {
      await repository.save('user-a', initial)
      const high = reviewedSession({ session_id: 'scored', scores: [{ question_id: 1, score: 9 }] })
      await service.afterReview({ userId: 'user-a', session: onDay(3, high) })
      await service.afterReview({ userId: 'user-a', session: onDay(2, resume('delayed-negative')) })
      const point = (await repository.load('user-a')).weak_points[0]!
      expect(point.improved).toBeTrue()
      expect(pointHistory(point)).toContainEqual(expect.objectContaining({ session_id: 'delayed-negative', event: 'reviewed' }))
    } finally { sessions.close(); vectors.close() }
  })

  for (const scored of [false, true]) test(`intervening archive reset reconciles an improvement (scored=${scored})`, async () => {
    const deviceA = await fixture([extraction([praise]), scored ? extraction() : extraction([praise])])
    const deviceB = await fixture([extraction([], [weakness])])
    const initial = defaultProfile(); initial.weak_points = [weakness]
    try {
      await deviceA.repository.save('user-a', initial)
      await deviceB.repository.save('user-a', initial)
      await deviceA.service.afterReview({ userId: 'user-a', session: onDay(1, resume('first-positive')) })
      await deviceB.service.afterReview({ userId: 'user-a', session: onDay(2, resume('negative')) })
      const last = scored
        ? reviewedSession({ session_id: 'high', scores: [{ question_id: 1, score: 9 }] })
        : resume('second-positive')
      await deviceA.service.afterReview({ userId: 'user-a', session: onDay(3, last) })
      const local = await deviceA.repository.load('user-a')
      const archive = await deviceB.repository.load('user-a')
      expect(local.weak_points[0]?.improved).toBeTrue()
      for (const restored of [mergeProfiles(local, archive), mergeProfiles(archive, local)]) {
        expect(restored.weak_points[0]?.improved).toBe(scored)
      }
    } finally {
      for (const device of [deviceA, deviceB]) { device.sessions.close(); device.vectors.close() }
    }
  })

  test('simultaneous imported praise and a reset leave the same streak in either merge order', async () => {
    const { service, repository, sessions, vectors } = await fixture([extraction([praise]), extraction([praise])])
    const date = '2020-04-01T12:00:00.000Z'
    const positive = defaultProfile(); const negative = defaultProfile()
    positive.weak_points = [{ ...weakness, history: [{ date, event: 'positive_evidence', session_id: 'praised' }] }]
    negative.weak_points = [{ ...weakness, history: [{ date, event: 'reviewed', session_id: 'failed', score: 4 }] }]
    try {
      for (const merged of [mergeProfiles(positive, negative), mergeProfiles(negative, positive)]) {
        await repository.save('user-a', merged)
        await service.afterReview({ userId: 'user-a', session: onDay(2, resume('after-reset')) })
        expect((await repository.load('user-a')).weak_points[0]?.improved).toBeFalse()
      }
    } finally { sessions.close(); vectors.close() }
  })

  for (const score of [5, 7, 7.5]) test(`an archived solo score of ${score} suppresses praise from the same session only`, async () => {
    const scoredDevice = await fixture([extraction([praise])])
    const unscoredDevice = await fixture([extraction([praise]), extraction([praise])])
    const probe = await fixture(Array(6).fill(extraction([praise])))
    const initial = defaultProfile()
    initial.weak_points = [weakness]
    const solo = onDay(2, reviewedSession({
      session_id: 'solo', mode: 'recording', topic: null, meta: { recording_mode: 'solo' },
      questions: [], scores: [{ question_id: 1, score }], overall: { avg_score: score },
    }))
    try {
      await scoredDevice.repository.save('user-a', initial)
      await unscoredDevice.repository.save('user-a', initial)
      await scoredDevice.service.afterReview({ userId: 'user-a', session: {
        ...solo, overall: { ...solo.overall, topics_covered: [{ id: 1, topic: weakness.point, score }] },
      } })
      await unscoredDevice.service.afterReview({ userId: 'user-a', session: solo })
      const scored = await scoredDevice.repository.load('user-a')
      const unscored = await unscoredDevice.repository.load('user-a')
      const later = onDay(3, resume('later-praise'))
      for (const merged of [mergeProfiles(scored, unscored), mergeProfiles(unscored, scored)]) {
        await probe.repository.save('user-a', merged)
        await probe.service.afterReview({ userId: 'user-a', session: later })
        await probe.service.afterReview({ userId: 'user-a', session: later })
        expect((await probe.repository.load('user-a')).weak_points[0]!.improved).toBeFalse()
      }

      // The old-format device legitimately counted the solo before it learned of the score.
      const earlier = onDay(1, resume('earlier-praise'))
      await unscoredDevice.service.afterReview({ userId: 'user-a', session: earlier })
      const improved = await unscoredDevice.repository.load('user-a')
      expect(improved.weak_points[0]!.improved).toBeTrue()
      for (const merged of [mergeProfiles(scored, improved), mergeProfiles(improved, scored)]) {
        expect(merged.weak_points[0]!.improved).toBeFalse()
        expect(mergeProfiles(merged, improved).weak_points[0]!.improved).toBeFalse()
        await probe.repository.save('user-a', merged)
        await probe.service.afterReview({ userId: 'user-a', session: later })
        expect((await probe.repository.load('user-a')).weak_points[0]!.improved_at).toBe(later.created_at)
      }

      // Previous versions could export that conflict with the improvement still set.
      const stale = structuredClone(improved)
      pointHistory(stale.weak_points[0]!).push(...pointHistory(scored.weak_points[0]!),
        { date: '2020-03-30', event: 'reviewed', session_id: 'old-failure', score: 4 })
      for (const imported of [mergeProfiles(defaultProfile(), stale), mergeProfiles(stale, defaultProfile())]) {
        expect(imported.weak_points[0]!.improved).toBeFalse()
      }
      const laterFailure = structuredClone(stale)
      pointHistory(laterFailure.weak_points[0]!).push({ date: '2020-04-04', event: 'reviewed', session_id: 'later-failure', score: 4 })
      expect(mergeProfiles(defaultProfile(), laterFailure).weak_points[0]!.improved).toBeFalse()
      await probe.repository.save('user-a', stale)
      await probe.service.afterReview({ userId: 'user-a', session: onDay(3, reviewedSession({
        session_id: 'another-score', scores: [{ question_id: 1, score: 6 }],
      })) })
      const corrected = (await probe.repository.load('user-a')).weak_points[0]!
      expect(corrected.improved).toBeFalse()
      expect(pointHistory(corrected).filter(entry => entry.event === 'regressed')).toBeEmpty()
      await probe.service.afterReview({ userId: 'user-a', session: later })
      expect((await probe.repository.load('user-a')).weak_points[0]!.improved).toBeTrue()
    } finally {
      for (const device of [scoredDevice, unscoredDevice, probe]) { device.sessions.close(); device.vectors.close() }
    }
  })

  test.each([
    'score on another point', 'legacy score on another point', 'pre-SM2 score on another point',
    'score with no matching point', 'unlinked fallback review',
  ])('archive praise from a differently linked recording: %s', async scenario => {
    const transaction = { point: '事务边界', topic: 'database', improved: false }
    const linked = scenario !== 'unlinked fallback review'
    const reply = extraction([transaction], linked ? [] : [weakness])
    const complete = await fixture([reply])
    const old = await fixture([extraction([transaction]), extraction([transaction])])
    const restored = await fixture(Array(4).fill(extraction([transaction])))
    const initial = defaultProfile()
    initial.weak_points = scenario === 'score with no matching point' ? [transaction] : [transaction, weakness]
    const recording = onDay(1, reviewedSession({ session_id: 'shared-solo', mode: 'recording', topic: null,
      meta: { recording_mode: 'solo' }, questions: [], scores: [{ question_id: 1, score: 7 }], overall: { avg_score: 7 },
    }))
    const later = onDay(2, resume('independent-praise'))
    try {
      await complete.repository.save('user-a', initial)
      await old.repository.save('user-a', initial)
      await complete.service.afterReview({ userId: 'user-a', session: linked
        ? { ...recording, overall: { ...recording.overall, topics_covered: [{ id: 1, topic: weakness.point, score: 7 }] } }
        : recording })
      await old.service.afterReview({ userId: 'user-a', session: recording })
      const fullCopy = await complete.repository.load('user-a')
      if (scenario === 'legacy score on another point' || scenario === 'pre-SM2 score on another point') delete fullCopy._linked_score_sessions
      if (scenario === 'pre-SM2 score on another point') {
        for (const event of pointHistory(fullCopy.weak_points[1]!)) delete event.sm2
      }
      const oldCopy = await old.repository.load('user-a')
      expect(pointHistory(oldCopy.weak_points[0]!)).toContainEqual(expect.objectContaining({ event: 'positive_evidence', session_id: 'shared-solo' }))
      const reviews = fullCopy.weak_points.flatMap(pointHistory).filter(entry => entry.event === 'reviewed')
      expect(reviews.map(entry => entry.score)).toEqual(scenario === 'score with no matching point' ? [] : [7])

      for (const merged of [mergeProfiles(fullCopy, oldCopy), mergeProfiles(oldCopy, fullCopy)]) {
        await restored.repository.save('user-a', mergeProfiles(merged, oldCopy))
        await restored.service.afterReview({ userId: 'user-a', session: later })
        expect((await restored.repository.load('user-a')).weak_points[0]?.improved).toBe(!linked)
        if (linked) {
          await restored.service.afterReview({ userId: 'user-a', session: onDay(3, resume('second-independent-praise')) })
          expect((await restored.repository.load('user-a')).weak_points[0]?.improved).toBeTrue()
        }
      }
      await old.service.afterReview({ userId: 'user-a', session: later })
      const alreadyImproved = await old.repository.load('user-a')
      expect(alreadyImproved.weak_points[0]?.improved).toBeTrue()
      for (const merged of [mergeProfiles(fullCopy, alreadyImproved), mergeProfiles(alreadyImproved, fullCopy)]) {
        expect(merged.weak_points[0]?.improved).toBe(!linked)
        expect(mergeProfiles(merged, alreadyImproved).weak_points[0]?.improved).toBe(!linked)
      }
    } finally {
      for (const device of [complete, old, restored]) { device.sessions.close(); device.vectors.close() }
    }
  })

  test('merging separate positive sessions waits for fresh praise and preserves a legacy improvement', async () => {
    const { service, repository, sessions, vectors } = await fixture([extraction(), extraction([praise])])
    const local = defaultProfile(); const archive = defaultProfile()
    const legacy = { point: '事务边界', topic: 'database', improved: true, improved_at: '2019-01-01T00:00:00Z' }
    local.weak_points = [legacy, { ...weakness, history: [{ date: '2020-04-01', event: 'positive_evidence', session_id: 'first' }] }]
    archive.weak_points = [{ ...legacy, improved: false, improved_at: undefined }, { ...weakness, history: [{ date: '2020-04-02', event: 'positive_evidence', session_id: 'second' }] }]
    try {
      for (const merged of [mergeProfiles(local, archive), mergeProfiles(archive, local)]) {
        expect(merged.weak_points.map(point => point.improved)).toEqual([true, false])
      }
      await repository.save('user-a', mergeProfiles(local, archive))
      await service.afterReview({ userId: 'user-a', session: onDay(3, resume('unrelated')) })
      expect((await repository.load('user-a')).weak_points.map(point => point.improved)).toEqual([true, false])
      const fresh = onDay(4, resume('fresh-praise'))
      await service.afterReview({ userId: 'user-a', session: fresh })
      const points = (await repository.load('user-a')).weak_points
      expect(points.map(point => point.improved)).toEqual([true, true])
      expect(points[1]!.improved_at).toBe(fresh.created_at)
      expect(pointHistory(points[1]!).filter(entry => entry.event === 'improved')).toEqual([
        expect.objectContaining({ session_id: fresh.session_id, date: fresh.created_at }),
      ])
    } finally { sessions.close(); vectors.close() }
  })

  test('three archives reconcile a duplicated positive session and an intervening reset in any import order', () => {
    const first = defaultProfile(); const copy = defaultProfile(); const reset = defaultProfile()
    const secondSession = { event: 'positive_evidence', session_id: 'second' }
    first.weak_points = [{ ...weakness, improved: true, improved_at: '2020-04-05', history: [
      { date: '2020-04-01', event: 'positive_evidence', session_id: 'first' },
      { ...secondSession, date: '2020-04-05' },
      { date: '2020-04-05', event: 'improved', session_id: 'second' },
    ] }]
    copy.weak_points = [{ ...weakness, history: [{ ...secondSession, date: '2020-04-04' }] }]
    reset.weak_points = [{ ...weakness, last_seen: '2020-04-03', history: [
      { date: '2020-04-03', event: 'reviewed', session_id: 'negative', score: 4, negative_evidence: true },
    ] }]
    const orders = [
      [first, copy, reset], [first, reset, copy], [copy, first, reset],
      [copy, reset, first], [reset, first, copy], [reset, copy, first],
    ]
    for (const order of orders) {
      const merged = order.reduce(mergeProfiles)
      expect(merged.weak_points[0]!.improved).toBeFalse()
      expect(order.reduce(mergeProfiles, merged).weak_points[0]!.improved).toBeFalse()
    }
  })

  test('a dated legacy improvement survives an older failure synchronized later', () => {
    const legacy = defaultProfile(); const delayed = defaultProfile()
    const improvedAt = '2020-04-03T12:00:00.000Z'
    legacy.weak_points = [{ ...weakness, improved: true, improved_at: improvedAt }]
    delayed.weak_points = [{ ...weakness, last_seen: '2020-04-04T12:00:00.000Z', history: [
      { date: '2020-04-02T12:00:00.000Z', event: 'reviewed', session_id: 'older-failure', score: 4 },
    ] }]
    for (const merged of [mergeProfiles(legacy, delayed), mergeProfiles(delayed, legacy)]) {
      expect(merged.weak_points[0]).toMatchObject({ improved: true, improved_at: improvedAt })
      expect(mergeProfiles(merged, delayed).weak_points[0]).toMatchObject({ improved: true, improved_at: improvedAt })
    }
  })

  test.each([
    ['2020-03-31T12:00:00.000Z', true],
    ['2020-04-02T12:00:00.000Z', false],
  ] as const)('a delayed failure on %s reconciles an improvement from two praise events', async (failedAt, improved) => {
    const { service, repository, sessions, vectors } = await fixture([extraction([praise]), extraction([praise]), extraction([], [weakness])])
    const initial = defaultProfile(); initial.weak_points = [weakness]
    try {
      await repository.save('user-a', initial)
      for (const day of [1, 3]) {
        await service.afterReview({ userId: 'user-a', session: onDay(day, resume(`praise-${day}`)) })
      }
      expect((await repository.load('user-a')).weak_points[0]!.improved).toBeTrue()
      await service.afterReview({ userId: 'user-a', session: { ...resume('late-failure'), created_at: failedAt } })
      const point = (await repository.load('user-a')).weak_points[0]!
      expect(point.improved).toBe(improved)
      expect(pointHistory(point)).toContainEqual(expect.objectContaining({ date: failedAt, event: 'reviewed', negative_evidence: true }))
    } finally { sessions.close(); vectors.close() }
  })

  test('solo recordings match topic IDs for individual improvement and SM-2 scores', async () => {
    const transaction = { point: '事务边界', topic: 'database' }
    const { service, repository, sessions, vectors } = await fixture([extraction([], [transaction])])
    const initial = defaultProfile()
    initial.weak_points = [weakness, { ...transaction, improved: true }]
    try {
      await repository.save('user-a', initial)
      await service.afterReview({ userId: 'user-a', session: reviewedSession({
        mode: 'recording', topic: null, questions: [], meta: { recording_mode: 'solo' },
        scores: [{ question_id: 'tx', score: 3 }, { question_id: 21, score: 8 }],
        overall: { avg_score: 5.5, topics_covered: [{ id: 21, topic: weakness.point, score: 8 }, { id: 'tx', topic: transaction.point, score: 3 }] },
      }) })
      const [gil, tx] = (await repository.load('user-a')).weak_points
      expect(gil).toMatchObject({ improved: true, sr: { last_score: 8, repetitions: 1 } })
      expect(tx).toMatchObject({ improved: false, sr: { last_score: 3, repetitions: 0 } })
    } finally { sessions.close(); vectors.close() }
  })
})

describe('long-term profile loop', () => {
  for (const pattern of [
    { supporting_wp_indices: [0, 9] }, { supporting_wp_indices: [0, 0] },
    { supporting_wp_indices: [0, 1] }, { supporting_wp_indices: [0, 2.5] },
    { supporting_wp_indices: [0, 2], confidence: 2 },
  ]) test(`invalid consolidation does not archive observations: ${JSON.stringify(pattern)}`, async () => {
    const extraction = { session_summary: '本次复盘', weak_points: [], strong_points: [], behavior_signals: [], avg_score: 7 }
    const { service, repository, sessions, vectors } = await fixture([JSON.stringify(extraction), JSON.stringify({ patterns: [
      { statement: '这一批的有效规律也不能部分提交', supporting_wp_indices: [0, 2], confidence: 0.8 },
      { statement: '非法规律', ...pattern },
    ] })])
    const initial = defaultProfile()
    initial.weak_points = ['事务机制', '索引机制', '缓存机制', '网络机制', 'GIL 机制'].map((point, index) => ({ point, topic: index < 2 ? 'database' : 'distributed', source: 'observed', improved: false }))
    await repository.save('user-a', initial)
    try {
      await service.afterReview({ userId: 'user-a', session: reviewedSession() })
      const stored = await repository.load('user-a')
      expect(stored.weak_points.some(point => point.source === 'consolidated' || point.archived_reason === 'superseded_by_consolidation')).toBeFalse()
      expect(stored.last_consolidation_at).toBe(initial.last_consolidation_at)
      expect((await vectors.listProfileMemories({ userId: 'user-a' })).some(row => row.content === '非法规律')).toBeFalse()
      expect(stored.stats.total_sessions).toBe(1)
    } finally { sessions.close(); vectors.close() }
  })

  test('uses actual scores for semantic weak-point review and preserves improve/regress evidence', async () => {
    const improvedExtraction = JSON.stringify({
      session_summary: 'GIL 回答已经较清晰', weak_points: [], strong_points: [{ point: 'GIL 机制讲解清晰', topic: 'python' }],
      behavior_signals: [
        { action: 'IMPROVE', id: 'reasoning.jump_to_conclusion', evidence_snippet: '会先说推导再下结论' },
        { action: 'ADD', id: 'communication.overlong_answer', namespace: 'communication', polarity: 'negative', description: '回答偏长', snippet: '结论后又重复了两次' },
      ], topic_mastery: { notes: '掌握较好' }, avg_score: 9,
    })
    const regressedExtraction = JSON.stringify({
      session_summary: 'GIL 底层原理仍有空白', weak_points: [{ point: '全局解释器锁原理不清', topic: 'python' }], strong_points: [],
      behavior_signals: [{ action: 'UPDATE', id: 'reasoning.jump_to_conclusion', snippet: '直接说会阻塞，没有解释原因' }], topic_mastery: { notes: '需要补底层机制' }, avg_score: 3,
    })
    const { service, repository, sessions, vectors } = await fixture([improvedExtraction, regressedExtraction])
    for (const sessionId of ['high-score', 'low-score']) await sessions.create({ sessionId, userId: 'user-a', mode: 'topic_drill' })
    const initial = defaultProfile()
    initial.weak_points.push({ point: 'GIL 机制理解不清', topic: 'python', source: 'observed', first_seen: '2026-01-01T00:00:00Z', last_seen: '2026-01-01T00:00:00Z', times_seen: 1, improved: false, sr: {} })
    initial.behavior_signals['reasoning.jump_to_conclusion'] = { namespace: 'reasoning', polarity: 'negative', description: '容易跳过推导', first_seen: '2026-01-01T00:00:00Z', last_seen: '2026-01-01T00:00:00Z', times_seen: 1, improved: false, examples: [] }
    await repository.save('user-a', initial)

    await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'high-score', scores: [{ question_id: 1, score: 9, difficulty: 4 }], overall: { avg_score: 9 }, transcript: [{ role: 'assistant', content: '解释 GIL' }, { role: 'user', content: '它保护解释器内部状态，也会影响 CPU 密集线程' }] }) })
    let profile = await repository.load('user-a')
    expect(profile.weak_points[0]).toMatchObject({ improved: true, sr: { last_score: 9, repetitions: 1 } })
    expect((profile.weak_points[0]!.history as Array<Record<string, unknown>>).map((item) => item.event)).toContain('improved')
    expect(profile.behavior_signals['reasoning.jump_to_conclusion']).toMatchObject({ improved: true })
    expect(profile.behavior_signals['communication.overlong_answer']).toMatchObject({ namespace: 'communication', description: '回答偏长', times_seen: 1, examples: [{ session_id: 'high-score', snippet: '结论后又重复了两次' }] })

    const duplicate = await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'high-score', scores: [{ question_id: 1, score: 9, difficulty: 4 }], overall: { avg_score: 9 } }) })
    expect(duplicate).toMatchObject({ extraction: { avg_score: 9 }, needsRetry: false })
    expect((await repository.load('user-a')).stats.total_sessions).toBe(1)

    await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'low-score' }) })
    profile = await repository.load('user-a')
    expect(profile.weak_points.filter((point) => point.source !== 'consolidated')).toHaveLength(1)
    expect(profile.weak_points[0]).toMatchObject({ point: 'GIL 机制理解不清', improved: false, times_seen: 2, sr: { last_score: 3, repetitions: 0, interval_days: 1 } })
    expect((profile.weak_points[0]!.history as Array<Record<string, unknown>>).map((item) => item.event)).toEqual(expect.arrayContaining(['reviewed', 'improved', 'regressed']))
    expect(profile.behavior_signals['reasoning.jump_to_conclusion']).toMatchObject({ improved: false, times_seen: 2, examples: [{ snippet: '直接说会阻塞，没有解释原因' }] })
    expect((profile.behavior_signals['reasoning.jump_to_conclusion']!.history as Array<Record<string, unknown>>).map((item) => item.event)).toEqual(['improved', 'regressed'])
    expect(profile.topic_mastery.python).toMatchObject({ score: 60, session_count: 2, notes: '需要补底层机制' })
    expect(profile.stats).toMatchObject({ total_sessions: 2, total_answers: 2, drill_sessions: 2, drill_avg_score: 6, avg_score: 6 })
    const memories = await vectors.listProfileMemories({ userId: 'user-a' })
    expect(memories.map((item) => item.chunkType)).toEqual(expect.arrayContaining(['session_summary', 'insight']))
    expect(memories.some((item) => item.chunkType === 'weak_point')).toBeFalse()
    sessions.close(); vectors.close()
  })

  test('creates a validated cross-topic consolidated pattern that accepts feedback', async () => {
    const extraction = JSON.stringify({ session_summary: '本次暴露 GIL 底层机制薄弱', weak_points: [{ point: 'GIL 底层机制说不清', topic: 'python' }], strong_points: [], behavior_signals: [], topic_mastery: { notes: '需要补强' }, avg_score: 3 })
    const consolidation = JSON.stringify({ patterns: [{ statement: '跨领域机制解释停留在表面', supporting_wp_indices: [0, 2, 4], topic: 'cross_cutting', confidence: 0.8 }] })
    const { service, repository, sessions, vectors, embeddingInputs } = await fixture([extraction, consolidation])
    await sessions.create({ sessionId: 'consolidate', userId: 'user-a', mode: 'topic_drill' })
    const initial = defaultProfile()
    initial.weak_points.push(
      { point: '事务边界解释不清', topic: 'database', source: 'observed', times_seen: 2, improved: false },
      { point: '索引选择依据不清', topic: 'database', source: 'observed', times_seen: 1, improved: false },
      { point: '缓存一致性机制不清', topic: 'distributed', source: 'observed', times_seen: 2, improved: false },
      { point: '网络重试边界不清', topic: 'distributed', source: 'observed', times_seen: 1, improved: false },
    )
    await repository.save('user-a', initial)
    await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'consolidate' }) })

    let profile = await repository.load('user-a')
    expect(profile.weak_points.find((point) => point.source === 'consolidated')).toMatchObject({ point: '跨领域机制解释停留在表面', confidence: 0.8, user_acknowledged: false, consolidates: ['事务边界解释不清', '缓存一致性机制不清', 'GIL 底层机制说不清'] })
    expect(profile.weak_points.filter((point) => point.archived_reason === 'superseded_by_consolidation')).toHaveLength(3)
    expect(embeddingInputs).toHaveLength(2)
    expect(embeddingInputs.flat()).not.toContain('跨领域机制解释停留在表面')
    await service.feedback(context, '跨领域机制解释停留在表面', 'accurate')
    profile = await repository.load('user-a')
    expect(profile.weak_points.find((point) => point.source === 'consolidated')).toMatchObject({ point: '跨领域机制解释停留在表面', confidence: 0.9, user_acknowledged: true })
    expect(await vectors.listProfileMemories({ userId: 'user-a', chunkTypes: ['weak_point'] })).toEqual([])
    sessions.close(); vectors.close()
  })

  test('refuting a pattern restores only the observations it still keeps archived', async () => {
    const { service, repository, sessions, vectors } = await fixture([])
    const initial = defaultProfile()
    const archived = { archived: true, archived_at: '2026-01-01', archived_reason: 'superseded_by_consolidation' }
    const observations = [
      { point: '事务边界', ...archived, times_seen: 3, sr: { repetitions: 2 } },
      { point: '网络重试', ...archived },
      { point: '共享观察', ...archived },
      { point: '重新观察', archived: false, history: [{ event: 'unarchived' }] },
      { point: '另行归档', ...archived, archived_reason: 'manual' },
      { point: '事务边界条件', ...archived },
    ]
    initial.weak_points = [
      ...observations,
      { point: '待核实规律', source: 'consolidated', confidence: 0.8, consolidates: observations.slice(0, 5).map(item => item.point) },
      { point: '另一条有效规律', source: 'consolidated', confidence: 0.7, consolidates: ['共享观察'] },
      { point: '旧规律', source: 'consolidated', archived: true, consolidates: ['网络重试'] },
    ]
    await repository.save('user-a', initial)
    try {
      const first = await service.feedback(context, '待核实规律', 'inaccurate')
      expect(first.confidence).toBe(0.5)
      expect((await repository.load('user-a')).weak_points.slice(0, observations.length)).toEqual(observations)

      const refuted = await service.feedback(context, '待核实规律', 'inaccurate')
      expect(refuted).toMatchObject({ archived: true, archived_reason: 'user_refuted' })
      const stored = await repository.load('user-a')
      for (const point of stored.weak_points.slice(0, 2)) {
        expect(point.archived).toBeFalse()
        expect(point).not.toHaveProperty('archived_at')
        expect(point).not.toHaveProperty('archived_reason')
        expect(point.history).toEqual([expect.objectContaining({ event: 'unarchived' })])
      }
      expect(stored.weak_points[0]).toMatchObject({ times_seen: 3, sr: { repetitions: 2 } })
      expect(stored.weak_points.slice(2, observations.length)).toEqual(observations.slice(2))
      expect((await service.dueReviews(context)).map(point => point.point)).toEqual(['事务边界', '网络重试', '重新观察'])

      await service.feedback(context, '另一条有效规律', 'inaccurate')
      expect((await repository.load('user-a')).weak_points[2]?.archived).toBeFalse()
    } finally { sessions.close(); vectors.close() }
  })

  test('refuting a pattern distinguishes same-text observations and keeps a genuinely shared observation archived', async () => {
    const extraction = { session_summary: '复盘', weak_points: [], strong_points: [], behavior_signals: [], avg_score: 7 }
    const patterns = [
      { statement: '数据库规律', supporting_wp_indices: [0, 2] },
      { statement: '网络规律', supporting_wp_indices: [1, 2] },
    ]
    const { service, repository, sessions, vectors } = await fixture([JSON.stringify(extraction), JSON.stringify({ patterns })])
    const initial = defaultProfile()
    initial.weak_points = [
      { point: '时序', topic: '数据库' }, { point: '时序', topic: '网络' },
      { point: '共享观察', topic: '并发', history: [
        { date: '2025-01-01', event: 'archived', reason: 'superseded by consolidation: 前次规律' },
        { date: '2025-02-01', event: 'unarchived' },
      ] },
      { point: '索引', topic: '数据库' }, { point: '重试', topic: '网络' },
      { point: '前次规律', source: 'consolidated', consolidates: ['共享观察'] },
    ]
    await repository.save('user-a', initial)
    try {
      await service.afterReview({ userId: 'user-a', session: reviewedSession({ scores: [] }) })
      await service.feedback(context, '数据库规律', 'inaccurate')
      const restored = await repository.load('user-a')
      expect(restored.weak_points.slice(0, 3).map(point => point.archived)).toEqual([false, true, true])
      await service.feedback(context, '网络规律', 'inaccurate')
      expect((await repository.load('user-a')).weak_points.slice(0, 3).map(point => point.archived)).toEqual([false, false, true])
      await service.feedback(context, '前次规律', 'inaccurate')
      expect((await repository.load('user-a')).weak_points.slice(0, 3).map(point => point.archived)).toEqual([false, false, false])
    } finally { sessions.close(); vectors.close() }
  })

  test.each([
    ['新规律', '旧规律'],
    ['旧规律', '新规律'],
  ])('refuting %s before %s preserves coverage from both named and legacy support', async (first, last) => {
    const extraction = { session_summary: '复盘', weak_points: [{ point: '事务边界', topic: '数据库' }], strong_points: [], behavior_signals: [], avg_score: 7 }
    const patterns = [{ statement: '新规律', supporting_wp_indices: [0, 1], confidence: 0.7 }]
    const { service, repository, sessions, vectors } = await fixture([JSON.stringify(extraction), JSON.stringify({ patterns })])
    const initial = defaultProfile()
    initial.weak_points = [
      { point: '事务边界', topic: '数据库', archived: true, archived_reason: 'superseded_by_consolidation' },
      { point: '共享观察', topic: '网络', history: [
        { date: '2025-01-01', event: 'archived', reason: 'superseded by consolidation: 旧规律' },
        { date: '2025-02-01', event: 'unarchived' },
      ] },
      { point: '索引', topic: '数据库' }, { point: '缓存', topic: '存储' }, { point: '重试', topic: '网络' },
      { point: '旧规律', source: 'consolidated', confidence: 0.7, consolidates: ['事务边界', '共享观察'] },
    ]
    await repository.save('user-a', initial)
    try {
      await service.afterReview({ userId: 'user-a', session: reviewedSession({ scores: [], topic: '数据库' }) })
      const before = await repository.load('user-a')
      expect(before.weak_points[0]).toMatchObject({ archived: true, history: [
        expect.objectContaining({ event: 'unarchived' }), expect.objectContaining({ event: 'reviewed' }),
        expect.objectContaining({ event: 'archived', reason: 'superseded by consolidation: 新规律' }),
      ] })
      await service.feedback(context, first, 'inaccurate')
      expect((await repository.load('user-a')).weak_points.slice(0, 2)).toEqual(before.weak_points.slice(0, 2))
      await service.feedback(context, last, 'inaccurate')
      const restored = (await repository.load('user-a')).weak_points.slice(0, 2)
      expect(restored.map(point => point.archived)).toEqual([false, false])
    } finally { sessions.close(); vectors.close() }
  })

  test('a named observation cannot account for two same-text references in a legacy pattern', async () => {
    const { service, repository, sessions, vectors } = await fixture([])
    const initial = defaultProfile()
    const archived = { archived: true, archived_reason: 'superseded_by_consolidation' }
    initial.weak_points = [
      { ...archived, point: '时序', topic: '网络', history: [{ event: 'archived', reason: 'superseded by consolidation: 新规律' }] },
      { ...archived, point: '时序', topic: '数据库', history: [{ event: 'archived', reason: 'superseded by consolidation: 旧规律' }] },
      { ...archived, point: '重试', topic: '并发' },
      { point: '新规律', source: 'consolidated', consolidates: ['时序', '重试'] },
      { point: '旧规律', source: 'consolidated', consolidates: ['时序', '时序'] },
    ]
    await repository.save('user-a', initial)
    try {
      await service.feedback(context, '新规律', 'inaccurate')
      expect((await repository.load('user-a')).weak_points.slice(0, 3).map(point => point.archived)).toEqual([true, true, false])
      await service.feedback(context, '旧规律', 'inaccurate')
      expect((await repository.load('user-a')).weak_points.slice(0, 3).map(point => point.archived)).toEqual([false, false, false])
    } finally { sessions.close(); vectors.close() }
  })

  test('merging a backup preserves the most recent archive transition in either direction', async () => {
    const { service, repository, sessions, vectors } = await fixture([])
    const backup = defaultProfile()
    backup.weak_points = [
      { point: '边界', last_seen: '2025-01-01', archived: true, archived_at: '2025-02-01', archived_reason: 'superseded_by_consolidation' },
      { point: '待核实', source: 'consolidated', confidence: 0.7, consolidates: ['边界'] },
    ]
    await repository.save('user-a', backup)
    try {
      await service.feedback(context, '待核实', 'inaccurate')
      const restored = await repository.load('user-a')
      for (const merged of [mergeProfiles(restored, backup), mergeProfiles(backup, restored)]) {
        const point = merged.weak_points[0]!
        expect(point.archived).toBeFalse()
        expect(point).not.toHaveProperty('archived_at')
        expect(point).not.toHaveProperty('archived_reason')
        expect(merged.weak_points[1]).toMatchObject({ archived: true, archived_reason: 'user_refuted' })
      }
      const rearchived = structuredClone(restored)
      Object.assign(rearchived.weak_points[0]!, { archived: true, archived_at: '2099-01-01', archived_reason: 'manual' })
      expect(mergeProfiles(restored, rearchived).weak_points[0]).toMatchObject({ archived: true, archived_at: '2099-01-01', archived_reason: 'manual' })
    } finally { sessions.close(); vectors.close() }
  })

  test('after cooldown, consolidation skips a refuted statement or support set but accepts new evidence', async () => {
    const extraction = { session_summary: '本次复盘', weak_points: [], strong_points: [], behavior_signals: [], avg_score: 7 }
    const patterns = [
      { statement: '已否定规律', supporting_wp_indices: [1, 3] },
      { statement: '同一组观察的另一种说法', supporting_wp_indices: [2, 0] },
      { statement: '部分重叠的新规律', supporting_wp_indices: [0, 3] },
    ]
    const { service, repository, sessions, vectors } = await fixture([JSON.stringify(extraction), JSON.stringify({ patterns })])
    const initial = defaultProfile()
    initial.last_consolidation_at = '2020-01-01T00:00:00Z'
    initial.weak_points = ['事务机制', '索引机制', '缓存机制', '网络机制', 'GIL 机制'].map((point, index) => ({
      point, topic: index < 2 ? 'database' : 'distributed',
    }))
    const refuted = { point: '已否定规律', source: 'consolidated', archived: true, archived_reason: 'user_refuted', consolidates: ['事务机制', '缓存机制', '事务机制'] }
    initial.weak_points.push(refuted)
    await repository.save('user-a', initial)
    try {
      await service.afterReview({ userId: 'user-a', session: reviewedSession({ scores: [] }) })
      const stored = await repository.load('user-a')
      expect(stored.weak_points.filter(point => point.source === 'consolidated')).toEqual([
        refuted, expect.objectContaining({ point: '部分重叠的新规律', consolidates: ['事务机制', '网络机制'] }),
      ])
      expect(stored.weak_points.filter(point => point.archived_reason === 'superseded_by_consolidation').map(point => point.point))
        .toEqual(['事务机制', '网络机制'])
    } finally { sessions.close(); vectors.close() }
  })

  test('ranks semantic session memory with time decay and includes due review context', async () => {
    const { service, repository, sessions, vectors, path } = await fixture([])
    const profile = defaultProfile()
    profile.weak_points.push({ point: 'GIL 机制需要复习', topic: 'python', source: 'observed', improved: false, sr: { next_review: '2020-01-01', ease_factor: 1.8 } })
    await repository.save('user-a', profile)
    const recent = new Date().toISOString()
    const old = new Date(Date.now() - 60 * 86_400_000).toISOString()
    for (const sessionId of ['recent', 'old']) await sessions.create({ sessionId, userId: 'user-a', mode: 'topic_drill' })
    const db = new Database(path)
    try { db.query("UPDATE sessions SET created_at = ? WHERE session_id = 'old'").run(old) } finally { db.close() }
    await vectors.appendProfileMemories({ userId: 'user-a', entries: [
      { chunkType: 'session_summary', content: '近期洞察', topic: 'python', sessionId: 'recent', metadata: {}, embedding: embedding('记忆检索'), createdAt: recent },
      { chunkType: 'session_summary', content: '较早洞察', topic: 'python', sessionId: 'old', metadata: {}, embedding: embedding('记忆检索'), createdAt: recent },
    ] })
    const results = await service.semanticHistory('user-a', 'python', '记忆检索', 5)
    expect(results.map((item) => item.content)).toEqual(['近期洞察', '较早洞察'])
    expect(results[0]!.score).toBeGreaterThan(results[1]!.score)
    expect(results[1]!.score).toBeCloseTo(0.7 + 0.3 * 0.5 ** (60 / 14), 5)
    const summary = await service.summary('user-a', 'python')
    expect(summary).toContain('本轮到期复习：GIL 机制需要复习')
    expect(summary.indexOf('近期洞察')).toBeLessThan(summary.indexOf('较早洞察'))
    sessions.close(); vectors.close()
  })

  test('retrieves across topics within one user and deduplicates before filling three slots', async () => {
    const { service, sessions, vectors } = await fixture([])
    for (const sessionId of ['one', 'duplicate', 'two', 'three']) await sessions.create({ sessionId, userId: 'user-a', mode: 'topic_drill' })
    await sessions.create({ sessionId: 'foreign', userId: 'user-b', mode: 'topic_drill' })
    const createdAt = new Date().toISOString()
    const memory = (content: string, sessionId?: string, chunkType: 'session_summary' | 'insight' = 'session_summary') => ({
      content, sessionId, chunkType, topic: 'distributed', createdAt, embedding: embedding('记忆检索'),
    })
    await vectors.appendProfileMemories({ userId: 'user-a', entries: [
      memory('共享状态解释不足', 'one'),
      memory('共享状态解释不足\n薄弱点：锁的边界', 'one', 'insight'),
      memory('共享状态解释不足', 'duplicate'),
      memory('事务隔离讲解不完整', 'two'),
      memory('无会话编号的历史'),
      memory('其他用户的会话被误关联', 'foreign'),
      memory('孤立向量', 'deleted'),
      memory('并发控制', 'three'),
    ] })
    await vectors.appendProfileMemories({ userId: 'user-b', entries: [memory('其他用户的私密历史', 'foreign')] })
    try {
      const result = await service.semanticHistory('user-a', 'python', '记忆检索')
      expect(result.map(row => row.content)).toEqual(['共享状态解释不足', '事务隔离讲解不完整', '并发控制'])
      expect(result.map(row => row.topic)).toEqual(['distributed', 'distributed', 'distributed'])
      expect(result[0]!.chunkType).toBe('session_summary')
    } finally { sessions.close(); vectors.close() }
  })

  test('S-12c: skip empty or stale indexes and propagate cancellation during the last vector read', async () => {
    const { service, sessions, vectors, embeddingInputs } = await fixture([])
    const controller = new AbortController()
    try {
      expect(await service.semanticHistory('user-a', 'python')).toEqual([])
      await sessions.create({ sessionId: 'cancel', userId: 'user-a', mode: 'topic_drill' })
      const row = { sessionId: 'cancel', chunkType: 'insight' as const, content: '旧记录', embedding: embedding('记忆检索'), createdAt: '' }
      await vectors.appendProfileMemories({ userId: 'user-a', entries: [row] })
      await vectors.invalidateUserVectors('user-a')
      expect(await service.semanticHistory('user-a', 'python')).toEqual([])
      expect(embeddingInputs).toHaveLength(0)
      await vectors.replaceSessionMemories({ userId: 'user-a', sessionId: 'cancel', entries: [row] })
      const list = vectors.listProfileMemories.bind(vectors)
      vectors.listProfileMemories = async input => {
        const rows = await list(input)
        controller.abort(new Error('cancelled after read'))
        return rows
      }
      await expect(service.semanticHistory('user-a', 'python', '记忆检索', 3, { ...context, signal: controller.signal })).rejects.toThrow('cancelled after read')
    } finally { sessions.close(); vectors.close() }
  })

  test('S-11d: discards a session deleted during query embedding and fills from remaining sessions', async () => {
    const { service, sessions, vectors, embeddings } = await fixture([])
    try {
      for (const sessionId of ['delete', 'keep']) {
        await sessions.create({ sessionId, userId: 'user-a', mode: 'topic_drill' })
        await vectors.appendProfileMemories({ userId: 'user-a', entries: [{
          sessionId, chunkType: 'session_summary', content: sessionId, createdAt: '', embedding: embedding('记忆检索'),
        }] })
      }
      embeddings.embed = async () => {
        await sessions.delete('delete', 'user-a')
        return [embedding('记忆检索')]
      }
      const result = await service.summary('user-a', 'python')
      expect(result).toContain('keep')
      expect(result).not.toContain('delete')
    } finally { sessions.close(); vectors.close() }
  })

  test('S-12: keep the best score for narrative summaries and preserve points in long fallback insights', async () => {
    const long = '详细说明'.repeat(700)
    const extraction = { session_summary: long, weak_points: [{ point: '薄弱证据' }], strong_points: [{ point: '强项证据' }], behavior_signals: [] }
    const { service, sessions, vectors, path } = await fixture([JSON.stringify(extraction)])
    const db = new Database(path)
    try {
      for (const sessionId of ['both', 'fallback', 'legacy']) await sessions.create({ sessionId, userId: 'user-a', mode: 'topic_drill' })
      await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'fallback' }) })
      const insight = (await vectors.listProfileMemories({ userId: 'user-a', chunkTypes: ['insight'] }))[0]!
      expect(insight.content.length).toBeLessThanOrEqual(2000)
      expect(insight.content).toContain('薄弱点：薄弱证据')
      expect(insight.content).toContain('强项：强项证据')
      db.exec("DELETE FROM memory_vectors WHERE chunk_type = 'session_summary'")
      db.exec("UPDATE sessions SET created_at = NULL WHERE session_id = 'legacy'")
      const match = embedding('记忆检索')
      await vectors.appendProfileMemories({ userId: 'user-a', entries: [
        { sessionId: 'both', chunkType: 'insight', content: '历史弱点列表', embedding: match, createdAt: '' },
        { sessionId: 'both', chunkType: 'session_summary', content: '纯叙事摘要', embedding: Float32Array.from([0.3, 0.9, 0, 0, 0, 0]), createdAt: '' },
        { sessionId: 'legacy', chunkType: 'insight', content: `${long}\n薄弱点：旧洞察要点`, embedding: match, createdAt: '1970-01-01T00:00:00Z' },
      ] })
      db.query("UPDATE memory_vectors SET embedding = ? WHERE session_id = 'fallback'").run(match)
      const results = await service.semanticHistory('user-a', 'python', '记忆检索')
      expect(results.find(row => row.sessionId === 'both')!.score).toBeGreaterThan(0.99)
      expect(results.find(row => row.sessionId === 'legacy')!.score).toBeCloseTo(0.7)
      const history = (await service.summary('user-a', 'python', '记忆检索')).split('历史语义洞察')[1]!
      expect(history).toContain('纯叙事摘要')
      expect(history).not.toContain('历史弱点列表')
      expect(history).toContain('薄弱点：薄弱证据')
      expect(history).toContain('强项：强项证据')
      expect(history).toContain('薄弱点：旧洞察要点')
      expect(history).not.toContain('1970')
    } finally { db.close(); sessions.close(); vectors.close() }
  })

  test('S-12: a matching insight can recall a narrative with zero or negative similarity in either row order', async () => {
    const { service, sessions, vectors } = await fixture([])
    try {
      for (const sessionId of ['zero', 'negative', 'miss', 'invalid']) await sessions.create({ sessionId, userId: 'user-a', mode: 'topic_drill' })
      const match = embedding('记忆检索')
      const zero = embedding('事务')
      const negative = Float32Array.from([-1, 0, 0, 0, 0, 0])
      const row = (sessionId: string, chunkType: 'session_summary' | 'insight', content: string, vector: Float32Array) =>
        ({ sessionId, chunkType, content, embedding: vector, createdAt: '' })
      await vectors.appendProfileMemories({ userId: 'user-a', entries: [
        row('zero', 'insight', '薄弱点：旧清单一', match),
        row('zero', 'session_summary', '低相关摘要', negative),
        row('zero', 'session_summary', '叙事一', zero),
        row('negative', 'session_summary', '叙事二', negative),
        row('negative', 'insight', '薄弱点：旧清单二', match),
        row('miss', 'session_summary', '未命中摘要', zero),
        row('miss', 'insight', '未命中洞察', negative),
        row('invalid', 'session_summary', '无效向量摘要', new Float32Array(6)),
        row('invalid', 'session_summary', '维度错误摘要', Float32Array.from([1, 0])),
        row('invalid', 'insight', '可用洞察', match),
      ] })
      const hits = await service.semanticHistory('user-a', 'python', '记忆检索', 10)
      expect(hits.map(hit => hit.content).sort()).toEqual(['叙事一', '叙事二', '可用洞察'].sort())
      expect(hits.every(hit => hit.score > 0.99)).toBeTrue()
      const prompt = await service.summary('user-a', 'python', '记忆检索')
      expect(prompt).toContain('叙事一')
      expect(prompt).toContain('叙事二')
      expect(prompt).not.toContain('旧清单')
    } finally { sessions.close(); vectors.close() }
  })

  test('S-12b: apply the latest feedback before limiting patterns in training, preparation and fit evidence', async () => {
    const { service, repository, sessions, vectors } = await fixture([])
    try {
      const profile = defaultProfile()
      const history = [{ event: 'user_refuted', date: '2026-03-02' }, { event: 'user_confirmed', date: '2026-03-01' }]
      profile.weak_points = [{ point: '被否定的规律', source: 'consolidated', confidence: 0.95, history }]
      profile.stats.total_sessions = 9
      await repository.save('user-a', profile)
      expect(await service.summary('user-a', undefined, undefined, { evidenceOnly: true })).toBe('')
      for (const point of ['规律甲', '规律乙', '规律丙']) profile.weak_points.push({ point, source: 'consolidated', confidence: 0.8 })
      await repository.save('user-a', profile)
      for (const topic of [undefined, 'python']) {
        const summary = await service.summary('user-a', topic)
        expect(summary).not.toContain('被否定的规律')
        expect(summary).toContain('规律丙')
      }
      history.push({ event: 'user_confirmed', date: '2026-03-03' })
      await repository.save('user-a', profile)
      for (const topic of [undefined, 'python']) expect(await service.summary('user-a', topic)).toContain('被否定的规律')
    } finally { sessions.close(); vectors.close() }
  })

  for (const reason of ['cancel', 'lease', 'outage']) test(`S-12c: propagate the caller context through history embedding (${reason})`, async () => {
    const { service, sessions, repository, vectors, embeddings } = await fixture([])
    const controller = new AbortController()
    let lost = false
    const request = { userId: 'user-a', requestId: 'real-request', signal: controller.signal, async assertActive() { if (lost) throw new Error('lease lost') } }
    try {
      await sessions.create({ sessionId: 'one', userId: 'user-a', mode: 'topic_drill' })
      await vectors.appendProfileMemories({ userId: 'user-a', entries: [{ sessionId: 'one', content: '历史', chunkType: 'insight', createdAt: '', embedding: embedding('记忆检索') }] })
      const profile = defaultProfile()
      profile.weak_points.push({ point: '主动复习', topic: 'python' })
      await repository.save('user-a', profile)
      let received: RequestContext | undefined
      embeddings.embed = async ctx => {
        received = ctx
        if (reason === 'cancel') controller.abort(new Error('cancelled'))
        if (reason === 'lease') { lost = true; return [embedding('记忆检索')] }
        throw new Error('provider error')
      }
      const pending = service.summary('user-a', 'python', '记忆检索', { context: request })
      if (reason === 'outage') {
        const summary = await pending
        expect(summary).toContain('主动复习')
        expect(summary).not.toContain('历史语义洞察')
      } else await expect(pending).rejects.toThrow(reason === 'cancel' ? 'cancelled' : 'lease lost')
      expect(received).toBe(request)
    } finally { sessions.close(); vectors.close() }
  })

  test('uses only active training needs in the query and bounds historical context', async () => {
    const { service, repository, sessions, vectors, embeddingInputs, embeddings } = await fixture([])
    for (const index of [0, 1, 2]) await sessions.create({ sessionId: `session-${index}`, userId: 'user-a', mode: 'topic_drill' })
    const profile = defaultProfile()
    profile.weak_points.push(
      { point: 'GIL 调度机制', topic: 'python', improved: false, sr: { next_review: '2020-01-01' } },
      { point: '已经改善的知识点', topic: 'python', improved: true },
      { point: '已归档知识点', topic: 'python', archived: true },
    )
    await repository.save('user-a', profile)
    await vectors.appendProfileMemories({ userId: 'user-a', entries: Array.from({ length: 3 }, (_, index) => ({
      chunkType: 'session_summary' as const, content: `历史${index}：${'有效证据'.repeat(300)}`, topic: 'concurrency', sessionId: `session-${index}`,
      // Positive but below the old 0.3 cutoff: ranked candidates must still be exposed.
      embedding: Float32Array.from([0.2, Math.sqrt(0.96), 0, 0, 0, 0]), createdAt: new Date().toISOString(),
    })) })
    try {
      const summary = await service.summary('user-a', 'python', '训练 Python 多线程与共享状态')
      const query = embeddingInputs.at(-1)![0]!
      expect(query).toContain('训练 Python 多线程与共享状态')
      expect(query).toContain('优先复习：GIL 调度机制')
      expect(query).not.toContain('已经改善')
      expect(query).not.toContain('已归档')
      const history = summary.split('历史语义洞察')[1]!
      expect(history).toContain('历史0：')
      expect(history).toContain('历史1：')
      expect(history).toContain('历史2：')
      expect(history.length).toBeLessThanOrEqual(2040)
      expect(history).toContain('concurrency')
      embeddings.embed = async () => { throw new Error('Embedding unavailable') }
      const fallback = await service.summary('user-a', 'python')
      expect(fallback).toContain('已知知识薄弱点：GIL 调度机制')
      expect(fallback).not.toContain('历史语义洞察')
    } finally { sessions.close(); vectors.close() }
  })
})

test('Copilot first disproves a prediction, then confirms it when the review explicitly identifies it', async () => {
  const { service, repository, sessions, vectors } = await fixture([
    JSON.stringify({ session_summary: 'GIL 讲解清晰', weak_points: [], strong_points: [{ point: 'GIL 原理清晰', topic: 'python' }], behavior_signals: [], avg_score: 9 }),
    JSON.stringify({ session_summary: 'GIL 原理仍不清楚', weak_points: [{ point: 'GIL 原理不清楚', topic: 'python' }], strong_points: [], behavior_signals: [], avg_score: 3 }),
  ])
  const initial = defaultProfile()
  const original = { point: 'GIL 原理', topic: '后端岗', source: 'predicted', improved: false, times_seen: 4, last_seen: new Date().toISOString(), history: [{ event: '预测历史' }] }
  initial.weak_points.push(original)
  await repository.save('user-a', initial)
  try {
    const first = reviewedSession({ session_id: 'copilot-good', mode: 'copilot', topic: null, scores: [{ question_id: 1, score: 9 }], overall: { avg_score: 9 } })
    await service.afterReview({ userId: 'user-a', session: first })
    await service.afterReview({ userId: 'user-a', session: first })
    let stored = await repository.load('user-a')
    expect(stored.stats).toMatchObject({ copilot_sessions: 1, copilot_avg_score: 9, total_sessions: 1, score_history: [{ mode: 'copilot' }] })
    expect(stored.weak_points[0]).toMatchObject({ source: 'predicted', archived: true, archived_reason: 'predicted_disproved', improved: false })
    expect(stored.weak_points[0]!.sr).toBeUndefined()
    await service.addPredictedWeakPoints({ userId: 'user-a', topic: original.topic, points: [original.point] })
    expect((await repository.load('user-a')).weak_points).toEqual(stored.weak_points)
    await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'copilot-bad', mode: 'copilot', topic: null }) })
    stored = await repository.load('user-a')
    expect(stored.stats).toMatchObject({ copilot_sessions: 2, copilot_avg_score: 6, total_sessions: 2 })
    expect(stored.weak_points).toHaveLength(1)
    expect(stored.weak_points[0]).toMatchObject({ source: 'observed', topic: 'python', times_seen: 1, improved: false, sr: { last_score: 3, repetitions: 0 } })
    expect(stored.weak_points[0]!.archived).toBeFalsy()
    expect(stored.weak_points[0]!.history).toContainEqual(expect.objectContaining(original.history[0]!))
    expect(stored.topic_mastery).toEqual({})
  } finally { sessions.close(); vectors.close() }
})

describe('JD prediction lifecycle', () => {
  const role = '后端岗'
  const point = 'GIL 原理'
  const old = '2020-01-01T00:00:00.000Z'
  const recent = () => new Date(Date.now() - 86400000).toISOString()
  const extraction = (weak = false) => JSON.stringify({
    session_summary: '复盘', weak_points: weak ? [{ point, topic: 'Python 解释器' }] : [],
    strong_points: [{ point, topic: 'python' }], behavior_signals: [],
  })
  const prediction = () => ({ point, topic: role, source: 'predicted', first_seen: old, last_seen: recent(), times_seen: 3, improved: false })

  test('prediction keys preserve language symbols through prep, scoring and backup merge', async () => {
    const { service, repository, sessions, vectors } = await fixture([extraction()])
    const initial = defaultProfile()
    const observed = { point: 'C# 泛型', topic: 'csharp', source: 'observed' }
    initial.weak_points = [observed]
    try {
      await repository.save('user-a', initial)
      await service.addPredictedWeakPoints({
        userId: 'user-a', topic: role, points: ['C# 基础', 'C++ 基础', 'Ｃ＃基础', 'C 基础', 'C++ 泛型', 'c#泛型'],
      })
      const expected = ['C# 基础', 'C++ 基础', 'C 基础', 'C++ 泛型']
      const prepared = await repository.load('user-a')
      expect(prepared.weak_points.filter(item => item.source === 'predicted').map(item => item.point)).toEqual(expected)

      await service.afterReview({ userId: 'user-a', session: reviewedSession({
        topic: 'csharp', questions: [{ id: 1, question: 'C#基础' }], scores: [{ question_id: 1, score: 9 }],
      }) })
      const reviewed = await repository.load('user-a')
      for (const profile of [reviewed, mergeProfiles(prepared, reviewed), mergeProfiles(reviewed, prepared)]) {
        const predictions = profile.weak_points.filter(item => item.source === 'predicted')
        expect(predictions.map(item => item.point)).toEqual(expected)
        expect(predictions.filter(item => item.archived)).toMatchObject([{ point: 'C# 基础', archived_reason: 'predicted_disproved' }])
      }
    } finally { sessions.close(); vectors.close() }
  })

  test('a legacy spelling duplicate is reviewed and promoted once, preserving both histories', async () => {
    const { service, repository, sessions, vectors } = await fixture([extraction(), extraction(), extraction(true)])
    const initial = defaultProfile()
    const earlier = { date: old, event: 'legacy_first' }
    const later = { date: recent(), event: 'legacy_later' }
    initial.weak_points = [
      { ...prediction(), history: [earlier] },
      { ...prediction(), point: 'GIL原理', history: [earlier, later] },
    ]
    const review = (sessionId: string, scores: number[]) => service.afterReview({ userId: 'user-a', session: reviewedSession({
      session_id: sessionId,
      questions: scores.map((_, id) => ({ id, question: id === 0 ? 'GIL原理' : point })),
      scores: scores.map((score, id) => ({ question_id: id, score })),
    }) })
    try {
      await repository.save('user-a', initial)
      expect((await service.get(context)).weak_points).toMatchObject([{ point, source: 'predicted', history: [earlier, later] }])
      expect((await repository.load('user-a')).weak_points).toHaveLength(2)
      await review('legacy-low', [4, 9])
      const afterLow = (await repository.load('user-a')).weak_points
      expect(afterLow).toHaveLength(1)
      expect(afterLow[0]?.archived).toBeFalsy()
      expect(afterLow[0]?.history).toMatchObject([earlier, later, { session_id: 'legacy-low', score: 4 }])

      await review('legacy-high', [9])
      expect((await repository.load('user-a')).weak_points).toMatchObject([{
        point, source: 'predicted', archived_reason: 'predicted_disproved',
      }])

      await review('legacy-confirmed', [9])
      const confirmed = (await repository.load('user-a')).weak_points
      expect(confirmed).toMatchObject([{ point, source: 'observed', topic: 'python', times_seen: 1, sr: { last_score: 9 } }])
      expect(confirmed[0]?.history).toEqual(expect.arrayContaining([
        { ...earlier, prediction_only: true }, { ...later, prediction_only: true },
        expect.objectContaining({ event: 'prediction_confirmed', role }),
      ]))
    } finally { sessions.close(); vectors.close() }
  })

  test('merging legacy duplicates preserves disproof and history in both directions', () => {
    const local = defaultProfile(), backup = defaultProfile()
    const original = prediction()
    const otherRole = { ...original, topic: '平台岗' }
    const earlier = { date: old, event: 'legacy_first' }
    const later = { date: recent(), event: 'legacy_later' }
    const reviewed = { date: recent(), event: 'prediction_reviewed', session_id: 'disproof', score: 9 }
    local.weak_points = [{ ...original, history: [earlier] }, { ...original, point: 'GIL原理', history: [earlier, later] }, otherRole]
    backup.weak_points = [{ ...original, archived: true, archived_at: recent(), archived_reason: 'predicted_disproved', history: [reviewed] }]

    for (const merged of [mergeProfiles(local, backup), mergeProfiles(backup, local)]) {
      expect(merged.weak_points).toHaveLength(2)
      const disproved = merged.weak_points.find(item => item.topic === role)
      expect(disproved).toMatchObject({ archived: true, archived_reason: 'predicted_disproved' })
      expect(disproved?.history).toHaveLength(3)
      expect(disproved?.history).toEqual(expect.arrayContaining([earlier, later, reviewed]))
      expect(merged.weak_points.find(item => item.topic === otherRole.topic)).toEqual(otherRole)
      expect(mergeProfiles(merged, local).weak_points).toEqual(merged.weak_points)
    }
  })

  test('drill scores review both a legacy observation and its matching job prediction', async () => {
    const { service, repository, sessions, vectors } = await fixture([extraction(), extraction()])
    const initial = defaultProfile()
    initial.weak_points = [{ point, topic: 'python', source: 'session', improved: false }, prediction()]
    try {
      await repository.save('user-a', initial)
      for (const { sessionId, date, scores, decisive, disproved } of [
        { sessionId: 'conflicting-scores', date: '2026-11-04T12:00:00Z', scores: [4, 9], decisive: 4, disproved: false },
        { sessionId: 'high-score', date: '2026-11-05T12:00:00Z', scores: [9], decisive: 9, disproved: true },
      ]) {
        await service.afterReview({ userId: 'user-a', session: reviewedSession({
          session_id: sessionId, mode: 'topic_drill', topic: 'python', created_at: date,
          questions: scores.map((_, id) => ({ id, question: point })),
          scores: scores.map((score, id) => ({ question_id: id, score })),
        }) })
        const [observed, predicted] = (await repository.load('user-a')).weak_points
        expect(observed).toMatchObject({ source: 'session', improved: disproved, sr: { last_score: decisive } })
        expect(predicted).toMatchObject({ source: 'predicted', improved: false })
        expect(Boolean(predicted!.archived)).toBe(disproved)
        expect(predicted!.archived_reason).toBe(disproved ? 'predicted_disproved' : undefined)
        expect(predicted!.history).toContainEqual(expect.objectContaining({ session_id: sessionId, score: decisive }))
        expect(predicted!.sr).toBeUndefined()
      }
    } finally { sessions.close(); vectors.close() }
  })

  test('resume extraction confirms only the matching target role when two jobs predict the same point', async () => {
    const { service, repository, sessions, vectors } = await fixture([extraction(true)])
    const otherJob = { ...prediction(), topic: '平台岗' }
    const initial = defaultProfile()
    initial.weak_points = [otherJob, prediction()]
    try {
      await repository.save('user-a', initial)
      await service.afterReview({ userId: 'user-a', session: reviewedSession({
        mode: 'resume', topic: null, meta: { target_role: role }, questions: [], scores: [],
      }) })
      const points = (await repository.load('user-a')).weak_points
      expect(points).toHaveLength(2)
      expect(points.find(item => item.source === 'predicted')).toEqual(otherJob)
      const confirmed = points.find(item => item.source === 'observed')
      expect(confirmed).toMatchObject({ point, topic: 'Python 解释器' })
      expect(confirmed?.history).toContainEqual(expect.objectContaining({ event: 'prediction_confirmed', role }))
    } finally { sessions.close(); vectors.close() }
  })

  test('repeated evidence stays with the confirmed role across extraction and scoring', async () => {
    const weak = { point, topic: 'python' }
    const extractions = [[weak], [weak, weak]]
    const replies = extractions.map(weak_points => JSON.stringify({ session_summary: '复盘', weak_points, strong_points: [], behavior_signals: [] }))
    const { service, repository, sessions, vectors } = await fixture(replies)
    const initial = defaultProfile()
    // The other job matches the extraction verbatim; the actual job uses a synonym.
    const otherJob = { ...prediction(), topic: '平台岗' }
    initial.weak_points = [otherJob, { ...prediction(), point: '全局解释器锁机制' }]
    try {
      for (const weakPoints of extractions) {
        await repository.save('user-a', initial)
        await service.afterReview({ userId: 'user-a', session: reviewedSession({
          session_id: `recording-${weakPoints.length}`, mode: 'recording', topic: null, meta: { position: role, recording_mode: 'dual' },
          questions: [{ id: 1, question: point }], scores: [{ question_id: 1, score: 9 }], overall: { avg_score: 6 },
        }) })
        const points = (await repository.load('user-a')).weak_points
        expect(points).toHaveLength(2)
        expect(points.find(item => item.source === 'predicted')).toEqual(otherJob)
        const confirmed = points.find(item => item.source === 'observed')!
        expect(confirmed).toMatchObject({ topic: 'python', improved: false, times_seen: 1, sr: { last_score: 9 } })
        expect((confirmed.history as Record<string, unknown>[]).filter(entry => entry.event === 'prediction_confirmed'))
          .toEqual([expect.objectContaining({ role })])
      }
    } finally { sessions.close(); vectors.close() }
  })

  test.each([
    { scores: [4, 9], reason: undefined }, { scores: [9, 4], reason: undefined },
    { scores: [7], reason: undefined }, { scores: [7, 8], reason: 'predicted_disproved' },
  ])('drill scores $scores resolve a job prediction once without starting SM-2', async ({ scores, reason }) => {
    const { service, repository, sessions, vectors } = await fixture([extraction()])
    const initial = defaultProfile(); initial.weak_points = [prediction()]
    try {
      await repository.save('user-a', initial)
      await service.afterReview({ userId: 'user-a', session: reviewedSession({
        questions: scores.map((_, id) => ({ id, question: point })), scores: scores.map((score, id) => ({ question_id: id, score })),
      }) })
      const stored = (await repository.load('user-a')).weak_points[0]!
      expect(stored).toMatchObject({ source: 'predicted', topic: role, improved: false })
      expect(stored.archived_reason).toBe(reason)
      expect(Boolean(stored.archived)).toBe(Boolean(reason))
      expect(stored.sr).toBeUndefined()
      if (scores.some(score => score < 5)) expect(stored.history).toContainEqual(expect.objectContaining({ session_id: 'session-1' }))
    } finally { sessions.close(); vectors.close() }
  })

  test('even an expired prediction becomes an observation on explicit extraction despite a high drill score', async () => {
    const { service, repository, sessions, vectors } = await fixture([extraction(), extraction(true)])
    const initial = defaultProfile()
    const legacyImprovement = { date: recent(), event: 'improved' }
    initial.weak_points = [{
      ...prediction(), last_seen: old, improved: true, improved_at: legacyImprovement.date, history: [legacyImprovement],
      sr: { last_score: 9, repetitions: 4 },
    }]
    try {
      await repository.save('user-a', initial)
      const scored = { scores: [{ question_id: 1, score: 9 }] }
      await service.afterReview({ userId: 'user-a', session: reviewedSession({ ...scored, session_id: 'score-after-expiry' }) })
      expect((await repository.load('user-a')).weak_points[0]).toMatchObject({ source: 'predicted', archived_reason: 'predicted_expired' })
      // Backfilling an earlier real interview must not replay a legacy improvement from an unverified forecast.
      await service.afterReview({ userId: 'user-a', session: reviewedSession({ ...scored, session_id: 'explicit-observation', created_at: '2021-01-01T00:00:00Z' }) })
      const promoted = await repository.load('user-a')
      const points = promoted.weak_points
      expect(points).toHaveLength(1)
      const converted = points[0]!
      expect(converted).toMatchObject({ source: 'observed', topic: 'python', times_seen: 1, improved: false, sr: { last_score: 9, repetitions: 1 } })
      expect(converted.first_seen).toEqual(converted.last_seen)
      expect(Date.parse(converted.first_seen!)).toBeGreaterThan(Date.parse(old))
      expect(converted.history).toContainEqual(expect.objectContaining(legacyImprovement))
      expect(converted.archived).toBeFalsy()
      for (const merged of [mergeProfiles(initial, promoted), mergeProfiles(promoted, initial)]) {
        expect(merged.weak_points).toHaveLength(1)
        expect(merged.weak_points[0]).toMatchObject({ topic: 'python', source: 'observed', first_seen: converted.first_seen, times_seen: 1, improved: false, sr: converted.sr })
        expect(merged.weak_points[0]!.history).toContainEqual(expect.objectContaining(legacyImprovement))
      }
    } finally { sessions.close(); vectors.close() }
  })

  test.each(['predicted_expired', 'predicted_disproved'])('a low score records evidence on an archived %s prediction without changing the archive', async reason => {
    const { service, repository, sessions, vectors } = await fixture([JSON.stringify({
      session_summary: '需要练习', weak_points: [], strong_points: [], behavior_signals: [],
    })])
    const initial = defaultProfile()
    initial.weak_points = [{ ...prediction(), archived: true, archived_reason: reason }]
    try {
      await repository.save('user-a', initial)
      await service.afterReview({ userId: 'user-a', session: reviewedSession({
        questions: [{ id: 1, question: point }], scores: [{ question_id: 1, score: 4 }],
      }) })
      expect((await repository.load('user-a')).weak_points[0]).toMatchObject({
        source: 'predicted', archived: true, archived_reason: reason,
        history: [expect.objectContaining({ event: 'prediction_reviewed', score: 4, session_id: 'session-1' })],
      })
    } finally { sessions.close(); vectors.close() }
  })

  test('two unscored strong-point matches leave a prediction awaiting validation', async () => {
    const { service, repository, sessions, vectors } = await fixture([extraction(), extraction()])
    const initial = defaultProfile(); initial.weak_points = [prediction()]
    try {
      await repository.save('user-a', initial)
      for (const session_id of ['praise-one', 'praise-two']) {
        await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id, mode: 'resume', topic: null, questions: [], scores: [] }) })
      }
      const stored = (await repository.load('user-a')).weak_points[0]!
      expect(stored).toMatchObject(initial.weak_points[0]!)
      expect(stored.archived).toBeFalsy()
      expect(stored.sr).toBeUndefined()
    } finally { sessions.close(); vectors.close() }
  })

  test('prep renews or reopens a prediction in place and skips normalized observations in another topic', async () => {
    const { service, repository, sessions, vectors } = await fixture([])
    const initial = defaultProfile()
    const observed = { topic: 'database', point: 'B Tree', source: 'session', times_seen: 2, last_seen: old }
    const expired = { ...prediction(), last_seen: old, history: [{ date: old, event: 'from_backup' }] }
    const expiredOther = { ...expired, point: '网络重试' }
    initial.weak_points = [observed, expired, expiredOther]
    try {
      await repository.save('user-a', initial)
      await service.addPredictedWeakPoints({ userId: 'user-a', topic: role, points: ['b tree', point] })
      const stored = await repository.load('user-a')
      expect(stored.weak_points).toHaveLength(3)
      expect(stored.weak_points[0]).toEqual(observed)
      const reopened = stored.weak_points[1]!
      expect(reopened).toMatchObject({ point, source: 'predicted', archived: false })
      expect(reopened.archived_reason).toBeUndefined()
      expect(reopened.history).toContainEqual(expired.history[0])
      expect(Date.parse(reopened.last_seen!)).toBeGreaterThan(Date.parse(old))
      expect(stored.weak_points[2]).toMatchObject({ archived: true, archived_reason: 'predicted_expired' })
      const backup = defaultProfile()
      backup.weak_points = [{ ...expired, archived: true, archived_at: old, archived_reason: 'predicted_expired' }]
      for (const merged of [mergeProfiles(backup, stored), mergeProfiles(stored, backup)]) {
        expect(merged.weak_points.filter(item => item.point === point)).toMatchObject([{ archived: false }])
      }
      await service.addPredictedWeakPoints({ userId: 'user-a', topic: role, points: [point] })
      const renewed = (await repository.load('user-a')).weak_points
      expect(renewed).toHaveLength(3)
      expect(renewed[1]!.first_seen).toBe(reopened.first_seen)
      expect(Date.parse(renewed[1]!.last_seen!)).toBeGreaterThanOrEqual(Date.parse(reopened.last_seen!))
    } finally { sessions.close(); vectors.close() }
  })

  test.each(['observed', 'session', undefined])('merging either direction preserves an observed fact with source %s', source => {
    const left = defaultProfile(), right = defaultProfile()
    left.weak_points = [{ ...prediction(), archived: true, archived_reason: 'predicted_disproved', archived_at: recent() }]
    right.weak_points = [{ point, topic: role, source, first_seen: recent(), times_seen: 1, sr: { last_score: 3 } }]
    for (const profile of [mergeProfiles(left, right), mergeProfiles(right, left)]) {
      expect(profile.weak_points).toHaveLength(1)
      const merged = profile.weak_points[0]!
      expect(merged.source).not.toBe('predicted')
      expect(merged.sr).toMatchObject({ last_score: 3 })
      expect(merged.archived).toBeFalsy()
    }
  })

  test('merging a confirmed prediction preserves the same prediction for another job', () => {
    const before = defaultProfile(), after = defaultProfile()
    const otherJob = { ...prediction(), topic: '平台岗' }
    const confirmation = { event: 'prediction_confirmed', role, prediction: point, date: recent() }
    before.weak_points = [prediction(), otherJob]
    after.weak_points = [
      { point, topic: 'python', source: 'observed', first_seen: confirmation.date, history: [confirmation] },
      otherJob,
    ]

    for (const merged of [mergeProfiles(before, after), mergeProfiles(after, before), mergeProfiles(after, after)]) {
      expect(merged.weak_points).toHaveLength(2)
      expect(merged.weak_points.find(item => item.source === 'predicted')).toMatchObject(otherJob)
      const observed = merged.weak_points.find(item => item.source === 'observed')
      expect(observed).toMatchObject({ point, topic: 'python', history: [confirmation] })
    }

    const legacy = defaultProfile()
    legacy.weak_points = [{ point, topic: 'another-domain', source: 'session' }]
    for (const merged of [mergeProfiles(after, legacy), mergeProfiles(legacy, after)]) {
      expect(merged.weak_points).toHaveLength(3)
      expect(merged.weak_points.find(item => item.source === 'predicted')).toMatchObject(otherJob)
    }
  })

  test('a unique cross-topic observation suppresses a matching active prediction from another backup', () => {
    const left = defaultProfile(), right = defaultProfile()
    left.weak_points = [prediction()]
    const observed = { point, topic: 'another-domain', source: 'session', sr: { last_score: 4 } }
    right.weak_points = [observed]
    for (const merged of [mergeProfiles(left, right), mergeProfiles(right, left)]) {
      expect(merged.weak_points).toHaveLength(1)
      expect(merged.weak_points[0]).toMatchObject(observed)
    }
    right.weak_points.push({ ...observed, topic: 'different-domain' })
    expect(mergeProfiles(left, right).weak_points).toHaveLength(3)
  })

  test('a renewed prediction keeps its full 30 days across archive time zones', async () => {
    const { service, repository, sessions, vectors } = await fixture([])
    const expired = defaultProfile()
    const earlier = '2025-01-01T10:00:00+08:00' // 02:00 UTC
    const later = '2025-01-01T04:00:00.000Z'
    expired.weak_points = [{
      point, topic: role, source: 'predicted', first_seen: earlier, last_seen: earlier,
      archived: true, archived_reason: 'predicted_expired', archived_at: '2025-01-31T02:00:00.000Z',
    }]
    try {
      for (const seen of [
        { first_seen: earlier, last_seen: later },
        { first_seen: later },
        { first_seen: later, last_seen: 'unknown' },
      ]) {
        const renewed = defaultProfile()
        renewed.weak_points = [{ point, topic: role, source: 'predicted', archived: false, ...seen }]
        for (const merged of [mergeProfiles(expired, renewed), mergeProfiles(renewed, expired)]) {
          await repository.save('user-a', merged)
          setSystemTime(new Date('2025-01-31T03:00:00.000Z'))
          expect((await service.get(context)).weak_points).toMatchObject([{ point, last_seen: later, archived: false }])
          setSystemTime(new Date('2025-01-31T04:00:00.000Z'))
          expect((await service.get(context)).weak_points).toMatchObject([{
            point, archived: true, archived_reason: 'predicted_expired', archived_at: '2025-01-31T04:00:00.000Z',
          }])
        }
      }
    } finally { setSystemTime(); sessions.close(); vectors.close() }
  })

  test.each([false, true])('merging a disproved prediction with a later backup (expired: %s) keeps it disproved', expired => {
    const disproved = defaultProfile(), backup = defaultProfile()
    disproved.weak_points = [{ ...prediction(), archived: true, archived_at: old, archived_reason: 'predicted_disproved' }]
    const later = { ...prediction(), archived: expired, last_seen: recent() }
    backup.weak_points = [expired ? { ...later, archived_at: recent(), archived_reason: 'predicted_expired' } : later]
    for (const merged of [mergeProfiles(disproved, backup), mergeProfiles(backup, disproved)]) {
      expect(merged.weak_points).toHaveLength(1)
      expect(merged.weak_points[0]).toMatchObject({ source: 'predicted', archived: true, archived_reason: 'predicted_disproved' })
    }
  })

  test('global summaries label active predictions separately while scoped summaries omit job predictions', async () => {
    const { service, repository, sessions, vectors } = await fixture([])
    const initial = defaultProfile()
    initial.weak_points = [prediction(), { ...prediction(), point: '过期假设', last_seen: old }, { point: '历史观察', topic: role, source: 'session' }]
    try {
      await repository.save('user-a', initial)
      const summary = await service.summary('user-a')
      expect(summary).toContain('已知知识薄弱点：历史观察')
      expect(summary.split('\n').find(line => line.includes('已知知识薄弱点'))).not.toContain(point)
      expect(summary).toContain('待验证（JD 预测')
      expect(summary).toContain(point)
      expect(summary).not.toContain('过期假设')
      expect(await service.summary('user-a', role)).not.toContain(point)
      expect((await service.dueReviews(context)).map(item => item.point)).toEqual(['历史观察'])
    } finally { sessions.close(); vectors.close() }
  })
})

describe('SM-2 review chronology', () => {
  const reply = JSON.stringify({ session_summary: '复盘', weak_points: [], strong_points: [], behavior_signals: [] })
  function mixedVersionProfiles(oldHasId: boolean, oldId = 's') {
    const date = '2026-12-05T08:00:00.000Z'
    const extractedAt = '2026-12-05T09:23:09.154Z'
    const evidence = '解释 GIL (9/10)'
    const one = sm2Update({}, 9, new Date(date))
    const old = defaultProfile()
    old.session_extractions = { [oldId]: JSON.parse(reply) }
    old.stats.total_sessions = 1
    old.stats.score_history = [{ date: '2026-12-05', mode: 'topic_drill', topic: 'python', avg_score: 9, session_id: oldId }]
    old.weak_points = [{ point: 'GIL', topic: 'python', sr: one, improved: true, improved_at: extractedAt, history: [
      { date: extractedAt, event: 'reviewed', evidence, score: 9, ...(oldHasId ? { session_id: oldId } : {}) },
      { date: extractedAt, event: 'improved', evidence, ...(oldHasId ? { session_id: oldId } : {}) },
    ] }]
    const modern = defaultProfile()
    modern.stats.total_sessions = 1
    modern.stats.score_history = [{ date: '2026-12-05', mode: 'topic_drill', topic: 'python', avg_score: 9, session_id: 's' }]
    modern.session_extractions = { s: JSON.parse(reply) }
    modern.weak_points = [{ point: 'GIL', topic: 'python', improved: true, improved_at: date, sr: one, sr_baseline: {}, history: [
      { date, event: 'reviewed', session_id: 's', score: 9, evidence, sm2: true },
      { date, event: 'improved', session_id: 's', evidence },
    ] }]
    return { old, modern, date, one }
  }
  for (const oldHasId of [false, true]) {
    for (const same of [false, true]) test(`legacy baseline overlap: old ID=${oldHasId}, same session=${same}`, () => {
      const { old, modern, date, one } = mixedVersionProfiles(oldHasId, same ? 's' : 'different-session')
      const expected = same ? one : sm2Update(one, 9, new Date(date))
      for (const merged of [mergeProfiles(old, modern), mergeProfiles(modern, old)]) {
        const repeated = mergeProfiles(mergeProfiles(merged, old), modern)
        for (const point of [merged.weak_points[0]!, repeated.weak_points[0]!]) {
          expect(point.sr).toEqual(expected)
          expect((point.history as Record<string, unknown>[]).filter(entry => entry.event === 'reviewed')).toHaveLength(same ? 1 : 2)
        }
      }
    })
  }
  test('reimports repair an already double-counted mixed-version backup', () => {
    const { old, modern, date, one } = mixedVersionProfiles(false)
    const broken = structuredClone(modern)
    const point = broken.weak_points[0]!
    point.sr_baseline = one
    point.sr = sm2Update(one, 9, new Date(date))
    point.history = [...(old.weak_points[0]!.history as Record<string, unknown>[]), ...(point.history as Record<string, unknown>[])]
    for (const other of [old, modern]) {
      expect(mergeProfiles(broken, other).weak_points[0]?.sr).toEqual(one)
      expect(mergeProfiles(other, broken).weak_points[0]?.sr).toEqual(one)
    }
  })
  test('same-ID conflicting scores replay the lowest failing score when the old schedule can be rebuilt', () => {
    const { old, modern, date } = mixedVersionProfiles(true)
    const point = modern.weak_points[0]!
    point.sr = sm2Update({}, 4, new Date(date))
    point.history = [{ date, event: 'reviewed', session_id: 's', score: 4, sm2: true, negative_evidence: true }]
    for (const merged of [mergeProfiles(old, modern), mergeProfiles(modern, old)]) {
      expect(merged.weak_points[0]?.sr).toEqual(point.sr)
      expect(merged.weak_points[0]?.improved).toBeFalse()
    }
  })
  test('an incomplete old schedule keeps its baseline and a known overlap is counted once', () => {
    const { old, modern, date } = mixedVersionProfiles(true)
    const saved = sm2Update({ repetitions: 2, ease_factor: 2.3, interval_days: 3 }, 9, new Date(date))
    old.weak_points[0]!.sr = saved
    for (const merged of [mergeProfiles(old, modern), mergeProfiles(modern, old)]) {
      expect(merged.weak_points[0]?.sr).toEqual(saved)
      expect(mergeProfiles(merged, modern).weak_points[0]?.sr).toEqual(saved)
    }
  })
  test('an opaque anonymous baseline still admits independent confirmation from the scored review', () => {
    const { old, modern, date } = mixedVersionProfiles(false)
    const legacy = old.weak_points[0]!
    const saved = sm2Update({ repetitions: 2, ease_factor: 2.3, interval_days: 3 }, 9, new Date(date))
    legacy.sr = saved
    legacy.improved = false
    delete legacy.improved_at
    legacy.history = (legacy.history as Record<string, unknown>[]).filter(entry => entry.event === 'reviewed')
    // The modern copy was already improved, so this review has no transition of its own.
    const current = modern.weak_points[0]!
    current.history = (current.history as Record<string, unknown>[]).filter(entry => entry.event === 'reviewed')
    delete current.improved_at
    for (const merged of [mergeProfiles(old, modern), mergeProfiles(modern, old)]) {
      expect(merged.weak_points[0]?.sr).toEqual(saved)
      expect(merged.weak_points[0]?.improved).toBeTrue()
      expect(mergeProfiles(merged, modern).weak_points[0]?.sr).toEqual(saved)
    }
  })
  test('a conflicting low score regresses the point without replaying an opaque baseline twice', () => {
    const { old, modern, date } = mixedVersionProfiles(true)
    const saved = sm2Update({ repetitions: 2, ease_factor: 2.3, interval_days: 3 }, 9, new Date(date))
    old.weak_points[0]!.sr = saved
    const current = modern.weak_points[0]!
    current.sr = sm2Update({}, 4, new Date(date))
    current.history = [{ date, event: 'reviewed', session_id: 's', score: 4, sm2: true, negative_evidence: true }]
    for (const merged of [mergeProfiles(old, modern), mergeProfiles(modern, old)]) {
      const repeated = mergeProfiles(mergeProfiles(merged, old), modern)
      for (const point of [merged.weak_points[0]!, repeated.weak_points[0]!]) {
        expect(point.sr).toEqual(saved)
        expect(point.improved).toBeFalse()
      }
    }
  })
  test('anonymous reviews with ambiguous same-day sessions are not guessed from matching scores', () => {
    const { old, modern, one, date } = mixedVersionProfiles(false)
    old.stats.total_sessions = 2
    old.stats.score_history.push({ ...old.stats.score_history[0], session_id: 'also-reviewed' })
    expect(mergeProfiles(old, modern).weak_points[0]?.sr).toEqual(sm2Update(one, 9, new Date(date)))
  })
  for (const [id, score, improved] of [['other', 7, false], ['s', 7, false], ['s', 9, true]] as const) {
    test(`legacy anonymous fallback 9 preserves the known score ${score} for ${id}`, () => {
      const { old, modern, one } = mixedVersionProfiles(false)
      const legacy = old.weak_points[0]!
      legacy.improved = false
      delete legacy.improved_at
      legacy.history = (legacy.history as Record<string, unknown>[]).filter(entry => entry.event === 'reviewed')
      const date = '2026-12-06T08:00:00.000Z'
      const current = modern.weak_points[0]!
      current.sr = sm2Update({}, score, new Date(date))
      current.improved = improved
      current.history = [{ date, event: 'reviewed', session_id: id, score, sm2: true }]
      delete current.improved_at
      modern.stats.score_history = [{ date: '2026-12-06', avg_score: score, session_id: id }]
      modern.session_extractions = { [id]: JSON.parse(reply) }
      for (const merged of [mergeProfiles(old, modern), mergeProfiles(modern, old)]) {
        const point = merged.weak_points[0]!
        expect(point.improved).toBe(improved)
        expect(point.sr?.last_score).toBe(score)
        expect(point.sr?.repetitions).toBe(id === 's' ? 1 : Number(one.repetitions) + 1)
      }
    })
  }
  async function schedule(scores: number[], days: number[], order: number[], baseline: Record<string, unknown>) {
    const { service, repository, sessions, vectors } = await fixture(order.map(() => reply))
    const profile = defaultProfile()
    profile.weak_points = [{ point: 'GIL', topic: 'python', sr: baseline }]
    try {
      await repository.save('user-a', profile)
      for (const index of order) {
        const date = `2020-04-0${days[index]}T12:00:00Z`
        await service.afterReview({ userId: 'user-a', session: reviewedSession({
          session_id: `review-${index}`, created_at: date, updated_at: date, scores: [{ question_id: 1, score: scores[index]! }],
        }) })
      }
      return (await repository.load('user-a')).weak_points[0]?.sr
    } finally { sessions.close(); vectors.close() }
  }
  test('late scores reproduce the chronological schedule from a legacy SM-2 baseline', async () => {
    const baseline = { repetitions: 4, interval_days: 16, ease_factor: 1.8, last_score: 7, next_review: '2020-03-30' }
    const scores = [9, 4, 9]
    const expected = scores.reduce((state: Record<string, unknown>, score, index) =>
      sm2Update(state, score, new Date(`2020-04-0${index + 1}T12:00:00Z`)), baseline)
    expect(await schedule(scores, [1, 2, 3], [0, 1, 2], baseline)).toEqual(expected)
    expect(await schedule(scores, [1, 2, 3], [0, 2, 1], baseline)).toEqual(expected)
  })
  test('equal-time low scores settle the schedule identically in both delivery orders', async () => {
    const scores = [9, 4]
    const at = new Date('2020-04-01T12:00:00Z')
    const expected = sm2Update(sm2Update({}, 9, at), 4, at)
    expect(await schedule(scores, [1, 1], [0, 1], {})).toEqual(expected)
    expect(await schedule(scores, [1, 1], [1, 0], {})).toEqual(expected)
  })
  test('merging device scores and then backfilling a session replays each review once', async () => {
    const a = await fixture([reply, reply, reply])
    const b = await fixture([reply, reply])
    const baseline = { repetitions: 2, ease_factor: 2.1, interval_days: 3, next_review: '2020-03-30' }
    const initial = defaultProfile(); initial.weak_points = [{ point: 'GIL', topic: 'python', sr: baseline }]
    function session(day: number, score: number) {
      const date = `2020-04-0${day}T12:00:00Z`
      return reviewedSession({ session_id: `day-${day}`, created_at: date, updated_at: date, scores: [{ question_id: 1, score }] })
    }
    function expected(scores: [number, number][]) {
      return scores.reduce((state: Record<string, unknown>, [day, score]) =>
        sm2Update(state, score, new Date(session(day, score).created_at)), baseline)
    }
    try {
      for (const device of [a, b]) await device.repository.save('user-a', initial)
      await a.service.afterReview({ userId: 'user-a', session: session(4, 8) })
      await a.service.afterReview({ userId: 'user-a', session: session(1, 9) })
      await b.service.afterReview({ userId: 'user-a', session: session(2, 7) })
      await b.service.afterReview({ userId: 'user-a', session: session(4, 4) })
      const local = await a.repository.load('user-a')
      const archive = await b.repository.load('user-a')
      for (const merged of [mergeProfiles(local, archive), mergeProfiles(archive, local)]) {
        const repeated = mergeProfiles(mergeProfiles(merged, local), archive)
        for (const point of [merged.weak_points[0]!, repeated.weak_points[0]!]) {
          expect(point.sr).toEqual(expected([[1, 9], [2, 7], [4, 4]]))
          const reviews = (point.history as Record<string, unknown>[]).filter(event => event.event === 'reviewed')
          expect(reviews.map(event => event.session_id).sort()).toEqual(['day-1', 'day-2', 'day-4'])
        }
      }
      await a.repository.save('user-a', mergeProfiles(local, archive))
      await a.service.afterReview({ userId: 'user-a', session: session(3, 9) })
      expect((await a.repository.load('user-a')).weak_points[0]?.sr).toEqual(expected([[1, 9], [2, 7], [3, 9], [4, 4]]))
    } finally {
      for (const device of [a, b]) { device.sessions.close(); device.vectors.close() }
    }
  })
})

describe('anonymous legacy improvement transitions', () => {
  const sessionDate = '2026-12-05T08:00:00.000Z'
  const writtenAt = '2026-12-05T11:47:10.279Z'
  const schedule = sm2Update({}, 4, new Date(sessionDate))
  function profiles(independent = false) {
    const old = defaultProfile()
    const improvedAt = independent ? '2026-12-06T11:47:10.279Z' : writtenAt
    old.stats.score_history = [{ session_id: 'S', date: '2026-12-05' }]
    if (independent) old.stats.score_history.push({ session_id: 'another-session', date: '2026-12-06' })
    old.stats.total_sessions = old.stats.score_history.length
    // The old writer recorded the first score (4) and then improved on the second (9).
    old.weak_points = [{ point: 'GIL', topic: 'python', sr: schedule, improved: true, improved_at: improvedAt, history: [
      { date: writtenAt, event: 'reviewed', score: 4, evidence: 'GIL (4/10)' },
      { date: improvedAt, event: 'improved', evidence: 'GIL (9/10)' },
    ] }]
    const modern = defaultProfile()
    modern.weak_points = [{ point: 'GIL', topic: 'python', sr: schedule, sr_baseline: {}, improved: false, history: [
      { date: sessionDate, event: 'reviewed', session_id: 'S', score: 4, evidence: 'GIL (4/10)', negative_evidence: true, sm2: true },
    ] }]
    modern.stats.total_sessions = 1
    modern.stats.score_history = [{ session_id: 'S', date: '2026-12-05' }]
    return { old, modern }
  }
  for (const independent of [false, true]) test(`a legacy improvement survives a mixed-score merge only when independent=${independent}`, () => {
    const { old, modern } = profiles(independent)
    for (const merged of [mergeProfiles(old, modern), mergeProfiles(modern, old)]) {
      for (const restored of [merged, mergeProfiles(mergeProfiles(merged, old), modern)]) {
        expect(restored.weak_points[0]).toMatchObject({ improved: independent, sr: schedule })
      }
    }
  })
  test('an unrelated import preserves the original session ownership for a later scored copy', () => {
    const { old, modern } = profiles()
    const unrelated = defaultProfile()
    unrelated.stats.total_sessions = 1
    unrelated.stats.score_history = [{ session_id: 'B', date: '2026-12-05' }]
    for (const interim of [mergeProfiles(old, unrelated), mergeProfiles(unrelated, old)]) {
      expect(interim.weak_points[0]?.sr).toEqual(schedule)
      for (const merged of [mergeProfiles(interim, modern), mergeProfiles(modern, interim)]) {
        expect(merged.weak_points[0]).toMatchObject({ improved: false, sr: schedule })
        const history = merged.weak_points[0]?.history as Record<string, unknown>[]
        expect(history.filter(e => e.event === 'reviewed').map(e => e.session_id)).toEqual(['S'])
      }
    }
  })
  test('an original archive can identify an exact anonymous transition from a past mixed-version merge', () => {
    const { old, modern } = profiles()
    const broken = structuredClone(modern)
    const point = broken.weak_points[0]!
    point.improved = true; point.improved_at = writtenAt
    const entries = point.history as Record<string, unknown>[]
    entries.push({ date: writtenAt, event: 'improved', evidence: 'GIL (9/10)' })
    for (const merged of [mergeProfiles(broken, old), mergeProfiles(old, broken)]) {
      expect(merged.weak_points[0]).toMatchObject({ improved: false, sr: schedule })
      expect((merged.weak_points[0]?.history as Record<string, unknown>[]).filter(e => e.event === 'improved').map(e => e.session_id)).toEqual(['S'])
    }
    expect(mergeProfiles(broken, modern).weak_points[0]?.improved).toBeTrue()
    entries[1]!.evidence = '独立证据'
    expect(mergeProfiles(broken, old).weak_points[0]?.improved).toBeTrue()
  })
})

describe('embedding failure reconciliation rules', () => {
  const day = (n: number) => `2026-04-${String(n).padStart(2, '0')}T10:00:00.000Z`

  test('preserves a legacy opaque SM-2 baseline, retains earlier history without corrupting it, and replays newer reviews', async () => {
    const legacySr = { repetitions: 3, interval_days: 7, ease_factor: 2.3, last_score: 7, next_review: '2026-03-27' }
    const { service, repository, sessions, vectors } = await fixture([])
    const initial = defaultProfile()
    initial.session_extractions = { 'retry-session': { session_summary: '摘要', weak_points: [{ point: '全局解释器锁', topic: 'python' }], strong_points: [], behavior_signals: [] } }
    initial.weak_points = [
      {
        point: 'GIL 机制', topic: 'python', source: 'session', first_seen: '2026-01-01T00:00:00.000Z', last_seen: '2026-03-20T00:00:00.000Z',
        times_seen: 4, improved: false, sr: legacySr,
        history: [{ date: '2026-03-20T00:00:00.000Z', event: 'reviewed', score: 7, evidence: '旧记录' }],
      },
      {
        point: '全局解释器锁', topic: 'python', source: 'observed', first_seen: '2026-03-10T10:00:00.000Z', last_seen: day(1),
        times_seen: 2, improved: false, needs_reconcile: ['retry-session'],
        sr: sm2Update({}, 8, new Date(day(1))),
        history: [
          { date: '2026-03-10T10:00:00.000Z', event: 'reviewed', session_id: 'before-baseline', score: 3, evidence: '早期记录', sm2: true, negative_evidence: true },
          { date: day(1), event: 'reviewed', session_id: 'retry-session', score: 8, evidence: '后续高分', sm2: true },
        ],
      },
    ]
    await repository.save('user-a', initial)
    try {
      const result = await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'retry-session' }) })
      expect(result.needsRetry).toBeFalse()
      const stored = (await repository.load('user-a')).weak_points
      expect(stored).toHaveLength(1)
      expect(stored[0]).toMatchObject({
        point: 'GIL 机制',
        source: 'session',
        sr_baseline: legacySr,
        sr: sm2Update(legacySr, 8, new Date(day(1))),
        improved: true,
        improved_at: day(1),
      })
      expect(stored[0]?.needs_reconcile).toBeUndefined()
      expect(stored[0]?.history).toContainEqual(expect.objectContaining({ session_id: 'before-baseline', score: 3 }))
      expect(stored[0]?.history).toContainEqual(expect.objectContaining({ session_id: 'retry-session', score: 8 }))
    } finally { sessions.close(); vectors.close() }
  })

  test('same-session reconciliation keeps low-score and explicit-extraction priority and deducts duplicate negative counts', async () => {
    const replies = [
      JSON.stringify({
        session_summary: '高分答对但又提取同义薄弱点',
        weak_points: [{ point: '全局解释器锁', topic: 'python', score: 4 }],
        strong_points: [], behavior_signals: [], avg_score: 9,
      }),
      JSON.stringify({
        session_summary: '同场提取两个同义薄弱点',
        weak_points: [{ point: '事务边界', topic: 'database', score: 8 }, { point: '事务隔离边界', topic: 'database', score: 3 }],
        strong_points: [], behavior_signals: [], avg_score: 6,
      }),
      JSON.stringify({
        session_summary: '同场低分命中主条目且新建同义副本',
        weak_points: [{ point: '全局解释器锁细节', topic: 'python', score: 7 }],
        strong_points: [], behavior_signals: [], avg_score: 4,
      }),
    ]
    const { service, repository, sessions, vectors, embeddings } = await fixture(replies)
    const initial = defaultProfile()
    initial.weak_points = [{
      point: 'GIL 机制', topic: 'python', first_seen: day(1), last_seen: day(1), times_seen: 2, improved: false, sr: {}, sr_baseline: {},
      history: [{ date: day(1), event: 'reviewed', session_id: 'prior', score: 4, sm2: true, negative_evidence: true }],
    }]
    await repository.save('user-a', initial)
    const realEmbed = embeddings.embed.bind(embeddings)
    let failUpdate = true
    embeddings.embed = async (ctx, texts) => {
      if (failUpdate && ctx.requestId.includes('profile-update')) throw new Error('offline')
      return realEmbed(ctx, texts)
    }

    try {
      // Session 1: exact score 9 hits 'GIL 机制' (marking improved: true, not incrementing times_seen),
      // while synonym extraction (score 4) creates duplicate '全局解释器锁'.
      const s1 = reviewedSession({
        session_id: 'same-s1', created_at: day(2),
        questions: [{ id: 1, question: 'GIL 机制' }], scores: [{ question_id: 1, score: 9 }], overall: { avg_score: 9 },
      })
      expect((await service.afterReview({ userId: 'user-a', session: s1 })).needsRetry).toBeTrue()
      expect((await repository.load('user-a')).weak_points.find(p => p.point === 'GIL 机制')?.improved).toBeTrue()

      // Session 2: extracts two database synonyms in the same session.
      const s2 = reviewedSession({
        session_id: 'same-s2', topic: 'database', created_at: day(3),
        questions: [], scores: [], overall: { avg_score: 6 },
      })
      expect((await service.afterReview({ userId: 'user-a', session: s2 })).needsRetry).toBeTrue()

      // Session 3: low score 4 exact-matches 'GIL 机制' (times_seen 2 -> 3) AND creates synonym duplicate (+1).
      const s3 = reviewedSession({
        session_id: 'same-s3', created_at: day(4),
        questions: [{ id: 1, question: 'GIL 机制' }], scores: [{ question_id: 1, score: 4 }], overall: { avg_score: 4 },
      })
      expect((await service.afterReview({ userId: 'user-a', session: s3 })).needsRetry).toBeTrue()

      failUpdate = false
      expect((await service.afterReview({ userId: 'user-a', session: s1 })).needsRetry).toBeFalse()

      const stored = (await repository.load('user-a')).weak_points
      const gil = stored.find(p => p.point === 'GIL 机制')!
      const tx = stored.find(p => p.topic === 'database')!
      expect(stored).toHaveLength(2)
      // prior (2) + same-s1 explicit (+1, main wasn't negative) + same-s3 (+1, deducted duplicate) = 4
      expect(gil).toMatchObject({ improved: false, times_seen: 4, sr: { last_score: 4, repetitions: 0 } })
      const gilS1Reviews = (gil.history as Record<string, unknown>[]).filter(e => e.event === 'reviewed' && e.session_id === 'same-s1')
      expect(gilS1Reviews).toEqual([expect.objectContaining({ score: 4, negative_evidence: true })])
      expect((gil.history as Record<string, unknown>[]).some(e => e.event === 'regressed')).toBeTrue()

      // Two synonyms in same-s2 collapse into 1 observation with lowest score 3.
      expect(tx).toMatchObject({ times_seen: 1, sr: { last_score: 3, repetitions: 0 } })
      const txS2Reviews = (tx.history as Record<string, unknown>[]).filter(e => e.event === 'reviewed' && e.session_id === 'same-s2')
      expect(txS2Reviews).toHaveLength(1)
    } finally { sessions.close(); vectors.close() }
  })

  test('prevents transitive chaining, preserves ambiguous candidates, respects domain/axis/consolidated boundaries, and applies 0.8 strong-point threshold', async () => {
    const customVectors: Record<string, Float32Array> = {
      // Chain: A~B = cos(35°) ≈ 0.819 >= 0.75, B~C ≈ 0.819 >= 0.75, A~C = cos(70°) ≈ 0.342 < 0.75
      '链点A': Float32Array.from([1, 0, 0, 0]),
      '链点B': Float32Array.from([Math.cos(35 * Math.PI / 180), Math.sin(35 * Math.PI / 180), 0, 0]),
      '链点C': Float32Array.from([Math.cos(70 * Math.PI / 180), Math.sin(70 * Math.PI / 180), 0, 0]),
      // Ambiguous unmarked targets U1 and U2 both >= 0.75 to M
      '旧点U1': Float32Array.from([0, 0, 1, 0]),
      '旧点U2': Float32Array.from([0, 0, 0.98, 0.199]),
      '歧义点M': Float32Array.from([0, 0, 0.99, 0.141]),
      // Strong points: 0.79 below 0.8, 0.85 above 0.8 (on orthogonal axes so 0.79*0.85=0.6715 < 0.8)
      '强项基准': Float32Array.from([0, 0, 0, 1]),
      '强项不足阈值': Float32Array.from([0, Math.sqrt(1 - 0.79 ** 2), 0, 0.79]),
      '强项同义': Float32Array.from([0, 0, Math.sqrt(1 - 0.85 ** 2), 0.85]),
      // Cross-domain & performance & consolidated
      '事务隔离': Float32Array.from([1, 0, 0, 0]),
      '事务隔离机制': Float32Array.from([1, 0, 0, 0]),
      '跨会话规律': Float32Array.from([1, 0, 0, 0]),
      '表达偏慢': Float32Array.from([1, 0, 0, 0]),
    }
    const { service, repository, sessions, vectors, embeddings } = await fixture([])
    embeddings.embed = async (_ctx, texts) => texts.map(t => customVectors[t] ?? Float32Array.from([0, 1, 0, 0]))

    const initial = defaultProfile()
    initial.session_extractions = { s: { session_summary: '摘要', weak_points: [], strong_points: [], behavior_signals: [] } }
    initial.weak_points = [
      { point: '链点A', topic: 'python', first_seen: day(1), times_seen: 1 },
      { point: '链点B', topic: 'python', first_seen: day(2), times_seen: 1, needs_reconcile: ['s'] },
      { point: '链点C', topic: 'python', first_seen: day(3), times_seen: 1, needs_reconcile: ['s'] },
      { point: '旧点U1', topic: 'python', first_seen: day(1), times_seen: 1 },
      { point: '旧点U2', topic: 'python', first_seen: day(2), times_seen: 1 },
      { point: '歧义点M', topic: 'python', first_seen: day(3), times_seen: 1, needs_reconcile: ['s'] },
      { point: '事务隔离', topic: 'mysql', first_seen: day(1), times_seen: 1 },
      { point: '事务隔离', topic: 'postgres', first_seen: day(1), times_seen: 1 },
      { point: '事务隔离机制', topic: '综合', first_seen: day(2), times_seen: 1, needs_reconcile: ['s'] },
      { point: '跨会话规律', topic: 'cross_cutting', source: 'consolidated', first_seen: day(1), consolidates: ['链点A'] },
      { point: '表达偏慢', topic: 'python', axis: 'performance', first_seen: day(1) },
    ]
    initial.strong_points = [
      { point: '强项基准', topic: 'python', first_seen: day(1) },
      { point: '强项不足阈值', topic: 'python', first_seen: day(2), needs_reconcile: ['s'] },
      { point: '强项同义', topic: 'python', first_seen: day(3), needs_reconcile: ['s'] },
      { point: '强项同义', topic: 'database', first_seen: day(3), needs_reconcile: ['s'] },
      { point: '强项基准', topic: 'python', axis: 'performance', first_seen: day(1) },
    ]
    await repository.save('user-a', initial)
    try {
      const result = await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 's' }) })
      expect(result.needsRetry).toBeFalse()
      const stored = await repository.load('user-a')
      // All weak points preserved because every group is transitive, ambiguous, cross-domain, consolidated, or performance;
      // yet reconciliation concluded cleanly with all needs_reconcile flags cleared.
      expect(stored.weak_points).toHaveLength(initial.weak_points.length)
      expect(stored.weak_points.every(p => p.needs_reconcile === undefined)).toBeTrue()
      // Strong points: only '强项同义' in 'python' merged into '强项基准' (>= 0.8); 0.79, database, and performance all preserved.
      expect(stored.strong_points.map(p => `${p.point}:${p.topic}:${p.axis ?? ''}`)).toEqual([
        '强项基准:python:',
        '强项不足阈值:python:',
        '强项同义:database:',
        '强项基准:python:performance',
      ])
      expect(stored.strong_points.every(p => p.needs_reconcile === undefined)).toBeTrue()
    } finally { sessions.close(); vectors.close() }
  })

  test('selects primary by valid first_seen with timezone-aware comparison and order-independent tie-breaking', async () => {
    const orders = [
      [
        { point: '全局解释器锁', topic: 'python', first_seen: '', needs_reconcile: ['s'] },
        { point: 'GIL 机制', topic: 'python', first_seen: '2026-04-02T12:00:00+08:00', needs_reconcile: ['s'] },
        { point: 'GIL 原理', topic: 'python', first_seen: '2026-04-02T04:00:00.000Z', needs_reconcile: ['s'] },
      ],
      [
        { point: 'GIL 原理', topic: 'python', first_seen: '2026-04-02T04:00:00.000Z', needs_reconcile: ['s'] },
        { point: 'GIL 机制', topic: 'python', first_seen: '2026-04-02T12:00:00+08:00', needs_reconcile: ['s'] },
        { point: '全局解释器锁', topic: 'python', first_seen: '', needs_reconcile: ['s'] },
      ],
    ]
    const winners: string[] = []
    for (const points of orders) {
      const { service, repository, sessions, vectors } = await fixture([])
      const initial = defaultProfile()
      initial.session_extractions = { s: { session_summary: '摘要', weak_points: [], strong_points: [], behavior_signals: [] } }
      initial.weak_points = points.map(item => ({ ...item, source: 'observed', times_seen: 1 }))
      await repository.save('user-a', initial)
      try {
        await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 's' }) })
        const stored = (await repository.load('user-a')).weak_points
        expect(stored).toHaveLength(1)
        winners.push(stored[0]!.point)
      } finally { sessions.close(); vectors.close() }
    }
    // Invalid empty first_seen never wins; equal timestamps (12:00+08:00 === 04:00Z) tie-break deterministically by code-point order.
    expect(winners[0]).toBe(winners[1])
    expect(winners[0]).not.toBe('全局解释器锁')
  })

  test('rewrites pattern consolidates references on merge and restores primary correctly when patterns are refuted', async () => {
    const { service, repository, sessions, vectors } = await fixture([])
    const initial = defaultProfile()
    initial.session_extractions = { s: { session_summary: '摘要', weak_points: [], strong_points: [], behavior_signals: [] } }
    initial.weak_points = [
      {
        point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: day(1), last_seen: day(1), times_seen: 1,
        archived: true, archived_at: day(3), archived_reason: 'superseded_by_consolidation',
        history: [{ date: day(3), event: 'archived', reason: 'superseded by consolidation: 规律一' }],
      },
      {
        point: '全局解释器锁', topic: 'python', source: 'observed', first_seen: day(2), last_seen: day(2), times_seen: 1,
        needs_reconcile: ['s'],
        archived: true, archived_at: day(4), archived_reason: 'superseded_by_consolidation',
        history: [{ date: day(4), event: 'archived', reason: 'superseded by consolidation: 规律二' }],
      },
      { point: '事务边界', topic: 'database', source: 'observed', first_seen: day(1), archived: true, archived_reason: 'superseded_by_consolidation' },
      { point: '规律一', source: 'consolidated', confidence: 0.7, consolidates: ['GIL 机制', '事务边界'] },
      { point: '规律二', source: 'consolidated', confidence: 0.7, consolidates: ['GIL 机制', '全局解释器锁', '事务边界'] },
    ]
    await repository.save('user-a', initial)
    try {
      await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 's' }) })
      const merged = await repository.load('user-a')
      expect(merged.weak_points.filter(p => p.source !== 'consolidated')).toHaveLength(2)
      const r2 = merged.weak_points.find(p => p.point === '规律二')!
      expect(r2.consolidates).toEqual(['GIL 机制', '事务边界'])

      // Refuting 规律二 keeps GIL 机制 archived while 规律一 still covers it.
      await service.feedback(context, '规律二', 'inaccurate')
      expect((await repository.load('user-a')).weak_points.find(p => p.point === 'GIL 机制')?.archived).toBeTrue()

      // Refuting 规律一 restores GIL 机制.
      await service.feedback(context, '规律一', 'inaccurate')
      expect((await repository.load('user-a')).weak_points.find(p => p.point === 'GIL 机制')?.archived).toBeFalse()
    } finally { sessions.close(); vectors.close() }
  })

  test('prediction reconciliation enforces explicit extraction, multi-role isolation, expired/disproved confirmation, and C/C#/C++ separation', async () => {
    const customEmbed = (value: string): Float32Array => {
      if (/GIL|全局解释器锁/.test(value)) return Float32Array.from([1, 0, 0, 0, 0])
      if (/C#/.test(value) || /Ｃ＃/.test(value)) return Float32Array.from([0, 1, 0, 0, 0])
      if (/C\+\+/.test(value)) return Float32Array.from([0, 0, 1, 0, 0])
      if (/^C\s*基础/.test(value)) return Float32Array.from([0, 0, 0, 1, 0])
      return Float32Array.from([0, 0, 0, 0, 1])
    }

    // 1. Multi-role isolation: role-scoped session confirms only its own job; unscored/unroled sees ambiguity and preserves both.
    for (const hasRole of [true, false]) {
      const { service, repository, sessions, vectors, embeddings } = await fixture([
        JSON.stringify({ session_summary: '复盘', weak_points: [{ point: '全局解释器锁', topic: 'python' }], strong_points: [], behavior_signals: [] }),
      ])
      embeddings.embed = async (ctx, texts) => {
        if (ctx.requestId.includes('profile-update')) throw new Error('offline')
        return texts.map(customEmbed)
      }
      const initial = defaultProfile()
      initial.weak_points = [
        { point: 'GIL 机制', topic: '后端岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1), archived: true, archived_reason: 'predicted_disproved' },
        { point: 'GIL 机制', topic: '平台岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
      ]
      await repository.save('user-a', initial)
      await sessions.create({ sessionId: 'role-s', userId: 'user-a', mode: 'resume', meta: hasRole ? { target_role: '后端岗' } : {} })
      try {
        const s = reviewedSession({ session_id: 'role-s', mode: 'resume', topic: null, meta: hasRole ? { target_role: '后端岗' } : {}, questions: [], scores: [], created_at: day(5) })
        await service.afterReview({ userId: 'user-a', session: s })
        await service.afterReview({ userId: 'user-a', session: s })
        const stored = (await repository.load('user-a')).weak_points
        const remainingPredictions = stored.filter(p => p.source === 'predicted')
        const observed = stored.find(p => p.source === 'observed')!
        if (hasRole) {
          expect(remainingPredictions).toMatchObject([{ topic: '平台岗', source: 'predicted' }])
          expect(observed.archived).toBeFalsy()
          expect(observed.history).toContainEqual(expect.objectContaining({ event: 'prediction_confirmed', role: '后端岗' }))
        } else {
          expect(remainingPredictions).toHaveLength(2)
          expect((observed.history as Record<string, unknown>[]).some(e => e.event === 'prediction_confirmed')).toBeFalse()
        }
      } finally { sessions.close(); vectors.close() }
    }

    // 2. Non-extracted observation cannot confirm a prediction, and C/C#/C++ symbols stay distinct.
    {
      const { service, repository, sessions, vectors, embeddings } = await fixture([])
      embeddings.embed = async (_ctx, texts) => texts.map(customEmbed)
      const initial = defaultProfile()
      initial.session_extractions = {
        'no-extract': { session_summary: '无弱点提取', weak_points: [], strong_points: [{ point: '全局解释器锁', topic: 'python' }], behavior_signals: [] },
        'csharp-only': { session_summary: 'C# 弱点', weak_points: [{ point: 'Ｃ＃基础', topic: 'csharp' }], strong_points: [], behavior_signals: [] },
      }
      initial.weak_points = [
        { point: 'GIL 机制', topic: '后端岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
        { point: '全局解释器锁', topic: 'python', source: 'observed', first_seen: day(2), times_seen: 1, needs_reconcile: ['no-extract'] },
        { point: 'C 基础', topic: '后端岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
        { point: 'C# 基础', topic: '后端岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
        { point: 'C++ 基础', topic: '后端岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
        { point: 'Ｃ＃基础', topic: 'csharp', source: 'observed', first_seen: day(3), times_seen: 1, needs_reconcile: ['csharp-only'] },
      ]
      await repository.save('user-a', initial)
      try {
        await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'csharp-only' }) })
        const stored = (await repository.load('user-a')).weak_points
        // GIL prediction was NOT confirmed because 'no-extract' had no explicit weak_point extraction.
        expect(stored.some(p => p.source === 'predicted' && p.point === 'GIL 机制')).toBeTrue()
        // Only C# 基础 was confirmed by Ｃ＃基础; C 基础 and C++ 基础 remain independent predictions!
        expect(stored.filter(p => p.source === 'predicted' && /C/.test(p.point)).map(p => p.point)).toEqual(['C 基础', 'C++ 基础'])
        const csharp = stored.find(p => p.source === 'observed' && p.topic === 'csharp')!
        expect(csharp.history).toContainEqual(expect.objectContaining({ event: 'prediction_confirmed', role: '后端岗', prediction: 'C# 基础' }))
      } finally { sessions.close(); vectors.close() }
    }
  })

  test('unarchives consolidation-archived primary when a newer failed observation merges in, and preserves sourceless/session legacy observations and C/C#/C++ separation on failure', async () => {
    const customEmbed = (value: string): Float32Array => {
      if (/GIL|全局解释器锁/.test(value)) return Float32Array.from([1, 0, 0, 0])
      if (/C#/.test(value)) return Float32Array.from([0, 1, 0, 0])
      if (/C\+\+/.test(value)) return Float32Array.from([0, 0, 1, 0])
      return Float32Array.from([0, 0, 0, 1])
    }
    const { service, repository, sessions, vectors, embeddings } = await fixture([
      JSON.stringify({
        session_summary: '复盘',
        weak_points: [
          { point: '全局解释器锁', topic: 'python', score: 3 },
          { point: 'C++ 基础', topic: 'lang', score: 4 },
        ],
        strong_points: [], behavior_signals: [], avg_score: 4,
      }),
    ])
    let failUpdate = true
    embeddings.embed = async (ctx, texts) => {
      if (failUpdate && ctx.requestId.includes('profile-update')) throw new Error('offline')
      return texts.map(customEmbed)
    }
    const initial = defaultProfile()
    initial.weak_points = [
      {
        point: 'GIL 机制', topic: 'python', first_seen: day(1), last_seen: day(1), times_seen: 2,
        archived: true, archived_at: day(2), archived_reason: 'superseded_by_consolidation',
        history: [{ date: day(2), event: 'archived', reason: 'superseded by consolidation: 旧规律' }],
      },
      { point: 'C# 基础', topic: 'lang', source: 'session', first_seen: day(1), last_seen: day(1), times_seen: 1 },
    ]
    await repository.save('user-a', initial)
    try {
      const s = reviewedSession({ session_id: 'legacy-and-symbols', topic: null, created_at: day(5), questions: [], scores: [] })
      expect((await service.afterReview({ userId: 'user-a', session: s })).needsRetry).toBeTrue()
      const afterFail = await repository.load('user-a')
      // Under deterministic exact fallback, C++ 基础 must NOT collapse into C# 基础.
      expect(afterFail.weak_points.map(p => p.point)).toEqual(['GIL 机制', 'C# 基础', '全局解释器锁', 'C++ 基础'])

      failUpdate = false
      expect((await service.afterReview({ userId: 'user-a', session: s })).needsRetry).toBeFalse()
      const merged = await repository.load('user-a')
      expect(merged.weak_points.map(p => p.point)).toEqual(['GIL 机制', 'C# 基础', 'C++ 基础'])
      const gil = merged.weak_points[0]!
      expect(gil.archived).toBeFalse()
      expect(gil.archived_reason).toBeUndefined()
      expect(gil.source).toBeUndefined()
      expect(gil.times_seen).toBe(3)
      expect(gil.history).toContainEqual(expect.objectContaining({ event: 'unarchived' }))
      // Backup merge with older archived copy keeps the unarchived state.
      const restored = mergeProfiles(merged, initial)
      expect(restored.weak_points.find(p => p.point === 'GIL 机制')?.archived).toBeFalse()
      expect(restored.weak_points.find(p => p.point === 'C# 基础')?.source).toBe('session')
    } finally { sessions.close(); vectors.close() }
  })

  test('does not confirm another role prediction when session role lookup fails or the prior session record is missing', async () => {
    // 1. Transient sessions.get failure aborts reconciliation, retains needs_reconcile, and preserves other role prediction.
    {
      const { service, repository, sessions, vectors } = await fixture([])
      const initial = defaultProfile()
      initial.session_extractions = {
        'role-a': { session_summary: '后端复盘', weak_points: [{ point: '全局解释器锁', topic: 'python' }], strong_points: [], behavior_signals: [] },
      }
      initial.weak_points = [
        { point: 'GIL 机制', topic: '平台岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
        { point: '全局解释器锁', topic: 'python', source: 'observed', first_seen: day(2), times_seen: 1, needs_reconcile: ['role-a'] },
      ]
      await repository.save('user-a', initial)
      await sessions.create({ sessionId: 'role-a', userId: 'user-a', mode: 'resume', meta: { target_role: '后端岗' } })

      const originalGet = sessions.get.bind(sessions)
      let failGet = true
      sessions.get = async (sessionId, userId) => {
        if (failGet && sessionId === 'role-a') throw new Error('synthetic session read outage')
        return originalGet(sessionId, userId)
      }
      try {
        const failed = await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'role-a', mode: 'resume', topic: null, meta: { target_role: '后端岗' }, questions: [], scores: [] }) })
        expect(failed.needsRetry).toBeTrue()
        const stillPending = (await repository.load('user-a')).weak_points
        expect(stillPending).toHaveLength(2)
        expect(stillPending[0]).toMatchObject({ point: 'GIL 机制', topic: '平台岗', source: 'predicted' })
        expect(stillPending[1]?.needs_reconcile).toEqual(['role-a'])

        // Once DB recovers, role-a resolves to 后端岗 and does not confirm 平台岗.
        failGet = false
        const recovered = await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'role-a', mode: 'resume', topic: null, meta: { target_role: '后端岗' }, questions: [], scores: [] }) })
        expect(recovered.needsRetry).toBeFalse()
        const finalPoints = (await repository.load('user-a')).weak_points
        expect(finalPoints).toHaveLength(2)
        expect(finalPoints[0]).toMatchObject({ point: 'GIL 机制', topic: '平台岗', source: 'predicted' })
        expect(finalPoints[1]?.needs_reconcile).toBeUndefined()
      } finally { sessions.close(); vectors.close() }
    }

    // 2. Missing prior session record (unknown role) must not confirm a role-scoped prediction, while still allowing unlabelled prediction confirmation.
    {
      const { service, repository, sessions, vectors } = await fixture([])
      const initial = defaultProfile()
      initial.session_extractions = {
        'deleted-other': { session_summary: '已删除会话', weak_points: [{ point: '全局解释器锁', topic: 'python' }, { point: '缓存穿透细节', topic: 'cache' }], strong_points: [], behavior_signals: [] },
        'current-retry': { session_summary: '当前重试', weak_points: [], strong_points: [], behavior_signals: [] },
      }
      initial.weak_points = [
        { point: 'GIL 机制', topic: '平台岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
        { point: '缓存穿透', topic: '', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
        { point: '全局解释器锁', topic: 'python', source: 'observed', first_seen: day(2), times_seen: 1, needs_reconcile: ['deleted-other'] },
        { point: '缓存穿透细节', topic: 'cache', source: 'observed', first_seen: day(2), times_seen: 1, needs_reconcile: ['deleted-other'] },
      ]
      await repository.save('user-a', initial)
      await sessions.create({ sessionId: 'current-retry', userId: 'user-a', mode: 'topic_drill', topic: 'python' })
      try {
        const result = await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'current-retry' }) })
        expect(result.needsRetry).toBeFalse()
        const stored = (await repository.load('user-a')).weak_points
        // 平台岗 prediction stays untouched because deleted-other's role is unknown.
        expect(stored.some(p => p.source === 'predicted' && p.topic === '平台岗' && p.point === 'GIL 机制')).toBeTrue()
        // Unlabelled prediction can still be confirmed safely.
        expect(stored.some(p => p.source === 'predicted' && p.point === '缓存穿透')).toBeFalse()
        expect(stored.find(p => p.point === '缓存穿透细节')?.history).toContainEqual(expect.objectContaining({ event: 'prediction_confirmed', prediction: '缓存穿透' }))
      } finally { sessions.close(); vectors.close() }
    }
  })

  test('a merged observation group does not borrow wording from other sessions or anchors to confirm the current role prediction', async () => {
    const customVectors: Record<string, Float32Array> = {
      // Anchor/other-session wording sits at 0°; current session wording at 35° (sim=0.819 >= 0.75 with anchor);
      // Backend prediction sits at -35° (sim=0.819 >= 0.75 with anchor, but sim=cos(70°)=0.342 < 0.75 with current session!).
      '旧会话原文': Float32Array.from([1, 0, 0]),
      '当前后端会话原文': Float32Array.from([Math.cos(35 * Math.PI / 180), Math.sin(35 * Math.PI / 180), 0]),
      '后端岗位预测': Float32Array.from([Math.cos(-35 * Math.PI / 180), Math.sin(-35 * Math.PI / 180), 0]),
      // Two marked sessions in one merge group: platform session matches backend prediction directly, backend session does not.
      '平台会话原文': Float32Array.from([1, 0, 0]),
      '后端会话原文': Float32Array.from([Math.cos(35 * Math.PI / 180), Math.sin(35 * Math.PI / 180), 0]),
    }

    // Case 1: Unmarked anchor + marked backend session.
    {
      const { service, repository, sessions, vectors, embeddings } = await fixture([])
      embeddings.embed = async (_ctx, texts) => texts.map(t => customVectors[t] ?? Float32Array.from([0, 0, 1]))
      const initial = defaultProfile()
      initial.session_extractions = {
        'backend-s': { session_summary: '后端复盘', weak_points: [{ point: '当前后端会话原文', topic: 'python' }], strong_points: [], behavior_signals: [] },
      }
      initial.weak_points = [
        { point: '旧会话原文', topic: 'python', source: 'observed', first_seen: day(1), times_seen: 1 },
        { point: '当前后端会话原文', topic: 'python', source: 'observed', first_seen: day(2), times_seen: 1, needs_reconcile: ['backend-s'] },
        { point: '后端岗位预测', topic: '后端岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
      ]
      await repository.save('user-a', initial)
      await sessions.create({ sessionId: 'backend-s', userId: 'user-a', mode: 'resume', meta: { target_role: '后端岗' } })
      try {
        await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'backend-s', mode: 'resume', topic: null, meta: { target_role: '后端岗' }, questions: [], scores: [] }) })
        const stored = (await repository.load('user-a')).weak_points
        expect(stored.filter(p => p.source !== 'predicted')).toHaveLength(1)
        expect(stored.find(p => p.source !== 'predicted')).toMatchObject({ point: '旧会话原文', times_seen: 2 })
        // 后端岗位预测 MUST NOT be confirmed via 旧会话原文 because backend-s itself only extracted 当前后端会话原文 (sim=0.342 < 0.75).
        expect(stored.some(p => p.source === 'predicted' && p.point === '后端岗位预测')).toBeTrue()
      } finally { sessions.close(); vectors.close() }
    }

    // Case 2: Two marked sessions (平台岗 + 后端岗) merged together; 后端岗 must not borrow 平台岗's wording to confirm 后端岗位预测.
    {
      const { service, repository, sessions, vectors, embeddings } = await fixture([])
      embeddings.embed = async (_ctx, texts) => texts.map(t => customVectors[t] ?? Float32Array.from([0, 0, 1]))
      const initial = defaultProfile()
      initial.session_extractions = {
        'platform-s': { session_summary: '平台复盘', weak_points: [{ point: '平台会话原文', topic: 'python' }], strong_points: [], behavior_signals: [] },
        'backend-s': { session_summary: '后端复盘', weak_points: [{ point: '后端会话原文', topic: 'python' }], strong_points: [], behavior_signals: [] },
      }
      initial.weak_points = [
        { point: '平台会话原文', topic: 'python', source: 'observed', first_seen: day(1), times_seen: 1, needs_reconcile: ['platform-s'] },
        { point: '后端会话原文', topic: 'python', source: 'observed', first_seen: day(2), times_seen: 1, needs_reconcile: ['backend-s'] },
        { point: '后端岗位预测', topic: '后端岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
      ]
      await repository.save('user-a', initial)
      await sessions.create({ sessionId: 'platform-s', userId: 'user-a', mode: 'resume', meta: { target_role: '平台岗' } })
      await sessions.create({ sessionId: 'backend-s', userId: 'user-a', mode: 'resume', meta: { target_role: '后端岗' } })
      try {
        await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'backend-s', mode: 'resume', topic: null, meta: { target_role: '后端岗' }, questions: [], scores: [] }) })
        const stored = (await repository.load('user-a')).weak_points
        expect(stored.filter(p => p.source !== 'predicted')).toHaveLength(1)
        expect(stored.some(p => p.source === 'predicted' && p.point === '后端岗位预测')).toBeTrue()
      } finally { sessions.close(); vectors.close() }
    }
  })

  test('loads topic catalogue aliases even when only strong points need reconciliation', async () => {
    const topics = { python: { name: 'Python 解释器', dir: 'python_materials', icon: '' } }
    const { service, repository, sessions, vectors } = await fixture([], topics)
    const initial = defaultProfile()
    initial.session_extractions = {
      'strong-only': { session_summary: '仅强项待补偿', weak_points: [], strong_points: [{ point: '全局解释器锁调优', topic: 'Python 解释器' }], behavior_signals: [] },
    }
    initial.strong_points = [
      { point: 'GIL 调优', topic: 'python', first_seen: day(1) },
      { point: '全局解释器锁调优', topic: 'Python 解释器', first_seen: day(2), needs_reconcile: ['strong-only'] },
      { point: '全局解释器锁调优', topic: 'database', first_seen: day(2), needs_reconcile: ['strong-only'] },
    ]
    await repository.save('user-a', initial)
    try {
      const result = await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'strong-only' }) })
      expect(result.needsRetry).toBeFalse()
      const stored = await repository.load('user-a')
      expect(stored.strong_points.map(p => `${p.point}:${p.topic}`)).toEqual([
        'GIL 调优:python',
        '全局解释器锁调优:database',
      ])
      expect(stored.strong_points.every(p => p.needs_reconcile === undefined)).toBeTrue()
    } finally { sessions.close(); vectors.close() }
  })

  test('confirms the clearly highest-similarity JD prediction during reconciliation while keeping ties ambiguous', async () => {
    const unit = (deg: number) => Float32Array.from([Math.cos(deg * Math.PI / 180), Math.sin(deg * Math.PI / 180), 0])
    // Case 1: Two predictions in the same role group both >= 0.75, one clearly highest (~0.985 vs ~0.766).
    {
      const customVectors: Record<string, Float32Array> = {
        '全局解释器锁原理': unit(0),
        'GIL 机制': unit(10),       // cos(10°) ≈ 0.9848
        'Python 线程锁': unit(40),  // cos(40°) ≈ 0.7660
      }
      const { service, repository, sessions, vectors, embeddings } = await fixture([])
      embeddings.embed = async (_ctx, texts) => texts.map(t => customVectors[t] ?? Float32Array.from([0, 0, 1]))
      const initial = defaultProfile()
      initial.session_extractions = {
        'clear-winner': { session_summary: '复盘', weak_points: [{ point: '全局解释器锁原理', topic: 'python' }], strong_points: [], behavior_signals: [] },
      }
      initial.weak_points = [
        { point: 'GIL 机制', topic: '后端岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
        { point: 'Python 线程锁', topic: '后端岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
        { point: '全局解释器锁原理', topic: 'python', source: 'observed', first_seen: day(2), times_seen: 1, needs_reconcile: ['clear-winner'] },
      ]
      await repository.save('user-a', initial)
      await sessions.create({ sessionId: 'clear-winner', userId: 'user-a', mode: 'resume', meta: { target_role: '后端岗' } })
      try {
        const result = await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'clear-winner', mode: 'resume', topic: null, meta: { target_role: '后端岗' }, questions: [], scores: [] }) })
        expect(result.needsRetry).toBeFalse()
        const stored = (await repository.load('user-a')).weak_points
        expect(stored.some(p => p.source === 'predicted' && p.point === 'GIL 机制')).toBeFalse()
        expect(stored.some(p => p.source === 'predicted' && p.point === 'Python 线程锁')).toBeTrue()
        const observed = stored.find(p => p.point === '全局解释器锁原理')
        expect(observed?.history).toContainEqual(expect.objectContaining({ event: 'prediction_confirmed', role: '后端岗', prediction: 'GIL 机制' }))
        expect(observed?.needs_reconcile).toBeUndefined()
      } finally { sessions.close(); vectors.close() }
    }

    // Case 2: Equal-similarity tie (cos(25°) vs cos(-25°)) stays ambiguous and confirms neither prediction.
    {
      const customVectors: Record<string, Float32Array> = {
        '全局解释器锁原理': unit(0),
        '线程模型 A': unit(25),
        '线程模型 B': unit(-25),
      }
      const { service, repository, sessions, vectors, embeddings } = await fixture([])
      embeddings.embed = async (_ctx, texts) => texts.map(t => customVectors[t] ?? Float32Array.from([0, 0, 1]))
      const initial = defaultProfile()
      initial.session_extractions = {
        'tie-session': { session_summary: '复盘', weak_points: [{ point: '全局解释器锁原理', topic: 'python' }], strong_points: [], behavior_signals: [] },
      }
      initial.weak_points = [
        { point: '线程模型 A', topic: '后端岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
        { point: '线程模型 B', topic: '后端岗', source: 'predicted', first_seen: '2026-01-01T00:00:00Z', last_seen: day(1) },
        { point: '全局解释器锁原理', topic: 'python', source: 'observed', first_seen: day(2), times_seen: 1, needs_reconcile: ['tie-session'] },
      ]
      await repository.save('user-a', initial)
      await sessions.create({ sessionId: 'tie-session', userId: 'user-a', mode: 'resume', meta: { target_role: '后端岗' } })
      try {
        const result = await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'tie-session', mode: 'resume', topic: null, meta: { target_role: '后端岗' }, questions: [], scores: [] }) })
        expect(result.needsRetry).toBeFalse()
        const stored = (await repository.load('user-a')).weak_points
        expect(stored.filter(p => p.source === 'predicted').map(p => p.point)).toEqual(['线程模型 A', '线程模型 B'])
      } finally { sessions.close(); vectors.close() }
    }
  })

  test('preserves strong-point reconciliation markers when topic catalogue loading fails and merges once catalogue recovers', async () => {
    const topics = { python: { name: 'Python 解释器', dir: 'python_materials', icon: '' } }
    const { service, repository, sessions, vectors, knowledgeStore } = await fixture([], topics)
    const initial = defaultProfile()
    initial.session_extractions = {
      'topics-fail': { session_summary: '目录失败场次', weak_points: [], strong_points: [{ point: '全局解释器锁调优', topic: 'Python 解释器' }], behavior_signals: [] },
    }
    initial.strong_points = [
      { point: 'GIL 调优', topic: 'python', first_seen: day(1) },
      { point: '全局解释器锁调优', topic: 'Python 解释器', first_seen: day(2), needs_reconcile: ['topics-fail'] },
    ]
    await repository.save('user-a', initial)

    let failTopics = true
    const originalLoadTopics = knowledgeStore.loadTopics.bind(knowledgeStore)
    knowledgeStore.loadTopics = async (userId) => {
      if (failTopics) throw new Error('synthetic topics.json read failure')
      return originalLoadTopics(userId)
    }

    try {
      const failed = await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'topics-fail' }) })
      expect(failed.needsRetry).toBeTrue()
      const stillPending = await repository.load('user-a')
      expect(stillPending.strong_points).toHaveLength(2)
      expect(stillPending.strong_points[1]?.needs_reconcile).toEqual(['topics-fail'])

      // Once topics catalogue recovers, retry merges the aliased strong point cleanly.
      failTopics = false
      const recovered = await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'topics-fail' }) })
      expect(recovered.needsRetry).toBeFalse()
      const merged = await repository.load('user-a')
      expect(merged.strong_points).toHaveLength(1)
      expect(merged.strong_points[0]).toMatchObject({ point: 'GIL 调优', topic: 'python' })
      expect(merged.strong_points[0]?.needs_reconcile).toBeUndefined()
    } finally { sessions.close(); vectors.close() }

    // Also verify weak-point topic alias reconciliation preserves markers when loadTopics fails, while memory projection stays decoupled.
    {
      const { service, repository, sessions, vectors, knowledgeStore } = await fixture([], topics)
      const initial = defaultProfile()
      initial.session_extractions = {
        'topics-fail-weak': { session_summary: '目录失败弱项场次', weak_points: [{ point: '全局解释器锁', topic: 'Python 解释器' }], strong_points: [], behavior_signals: [] },
      }
      initial._pending_memory = {
        'topics-fail-weak': { createdAt: day(2), entries: [{ chunkType: 'session_summary', content: '目录失败弱项场次', topic: 'python' }] },
      }
      initial.weak_points = [
        { point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: day(1), times_seen: 1 },
        { point: '全局解释器锁', topic: 'Python 解释器', source: 'observed', first_seen: day(2), times_seen: 1, needs_reconcile: ['topics-fail-weak'] },
      ]
      await repository.save('user-a', initial)

      let failTopics = true
      const originalLoadTopics = knowledgeStore.loadTopics.bind(knowledgeStore)
      knowledgeStore.loadTopics = async (userId) => {
        if (failTopics) throw new Error('synthetic topics.json read failure')
        return originalLoadTopics(userId)
      }
      try {
        const failed = await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'topics-fail-weak' }) })
        expect(failed.needsRetry).toBeTrue()
        const mid = await repository.load('user-a')
        expect(mid._pending_memory).toBeUndefined()
        expect(mid.weak_points).toHaveLength(2)
        expect(mid.weak_points[1]?.needs_reconcile).toEqual(['topics-fail-weak'])

        failTopics = false
        const recovered = await service.afterReview({ userId: 'user-a', session: reviewedSession({ session_id: 'topics-fail-weak' }) })
        expect(recovered.needsRetry).toBeFalse()
        const merged = await repository.load('user-a')
        expect(merged.weak_points).toHaveLength(1)
        expect(merged.weak_points[0]).toMatchObject({ point: 'GIL 机制', topic: 'python', times_seen: 2 })
        expect(merged.weak_points[0]?.needs_reconcile).toBeUndefined()
      } finally { sessions.close(); vectors.close() }
    }
  })
})
