import { afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PersistentTaskQueue, ProfileService, InterviewService, RecordingService, defaultProfile, mergeProfiles, sm2Update, type CandidateProfileRepository, type InterviewSession, type InterviewDependencies, type ProfileDependencies, type ProfileMemoryEntry, type TaskRecord, type RequestContext, type CandidateProfilePort, type TopicMap } from '@techspar/core'
import { BunKnowledgeVectorRepository, BunInterviewSessionRepository, BunTaskRepository } from '@techspar/db'
import { FileCandidateProfileRepository } from '@techspar/platform'
import { boundaryApp, jsonHeaders, unavailable } from './contracts/test-app.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { while (cleanups.length) await cleanups.pop()!() })

const extraction = { session_summary: 'GIL needs practice', weak_points: [{ point: 'GIL', topic: 'python', score: 7 }], strong_points: [], behavior_signals: [], avg_score: 7 }
function session(sessionId = 'session-1'): InterviewSession {
  return { session_id: sessionId, user_id: 'user-a', mode: 'topic_drill', topic: 'python', questions: [{ id: 1, question: 'GIL?', focus_area: 'GIL', difficulty: 3 }], transcript: [{ role: 'user', content: 'Partial answer' }], scores: [{ question_id: 1, score: 7 }], overall: { avg_score: 7 }, review: 'Saved review', status: 'reviewed', meta: {}, weak_points: [], reference_answers: {}, review_error: null, created_at: '', updated_at: '' }
}

async function fixture(seedSession = true) {
  const root = await mkdtemp(join(tmpdir(), 'techspar-memory-retry-'))
  const path = join(root, 'test.db')
  const repository = new FileCandidateProfileRepository(root)
  const vectors = new BunKnowledgeVectorRepository(path); vectors.initialize()
  const sessions = new BunInterviewSessionRepository(path); sessions.initialize()
  cleanups.push(async () => { sessions.close(); vectors.close(); await rm(root, { recursive: true, force: true }) })
  if (seedSession) await sessions.create({ userId: 'user-a', sessionId: 'session-1', mode: 'topic_drill' })
  let llmCalls = 0
  let failure: 'none' | 'embedding' | 'storage' | 'partial' | 'nan' | 'dimension' = 'none'
  const deps: ProfileDependencies = {
    repository, vectors: {
      appendProfileMemories: vectors.appendProfileMemories.bind(vectors),
      listProfileMemories: vectors.listProfileMemories.bind(vectors),
      hasSessionMemorySource: vectors.hasSessionMemorySource.bind(vectors),
      async replaceSessionMemories(input) {
        if (failure === 'storage') throw new Error('synthetic storage outage')
        await vectors.replaceSessionMemories(input)
      },
    },
    ai: { async complete() { llmCalls++; return JSON.stringify(extraction) }, async *stream() {} },
    embeddings: {
      async embed(context, texts) {
        if (context.requestId.includes('memory-write')) {
          if (failure === 'embedding') throw new Error('synthetic embedding outage')
          if (failure === 'partial') return [Float32Array.from([1, 0])]
          if (failure === 'nan') return texts.map(() => Float32Array.from([NaN, 0]))
          if (failure === 'dimension') return texts.map((_, index) => Float32Array.from(index ? [1] : [1, 0]))
        }
        return texts.map(() => Float32Array.from([1, 0]))
      }, async signature() { return 'synthetic' }, reset() {},
    },
    // These ports are deliberately unavailable: projection retries must not use them.
    sessions: {} as ProfileDependencies['sessions'], tasks: {} as ProfileDependencies['tasks'],
    resume: {} as ProfileDependencies['resume'], knowledgeStore: {} as ProfileDependencies['knowledgeStore'],
  }
  return { root, path, repository, vectors, sessions, deps, service: new ProfileService(deps), calls: () => llmCalls, fail: (value: typeof failure) => { failure = value } }
}

function deletionService(f: Awaited<ReturnType<typeof fixture>>) {
  return new InterviewService({
    sessions: f.sessions, profile: f.service, ai: f.deps.ai, tasks: f.deps.tasks, resume: f.deps.resume,
    knowledgeStore: f.deps.knowledgeStore, ids: { next: () => 'unused' },
    states: unavailable as InterviewDependencies['states'], knowledge: unavailable as InterviewDependencies['knowledge'],
    settings: unavailable as InterviewDependencies['settings'],
  })
}

describe('retryable profile memory projection', () => {
  for (const patch of [
    { avg_score: 11 }, { dimension_scores: { technical_depth: '8' } },
    { weak_points: [{ point: '知识点', confidence: 2 }] },
    { topic_mastery: { python: { score: 101 } } },
    { behavior_signals: [{ action: 'DELETE', id: 'reasoning.example' }] },
    { behavior_signals: [{ action: 'ADD', id: 'invalid.example' }] },
    { behavior_signals: [{ action: 'ADD', id: 'reasoning.example', namespace: 'narrative' }] },
    { behavior_signals: [{ action: 'NOOP', id: 'reasoning.example', polarity: 'neutral' }] },
    { behavior_signals: [{ action: 'NOOP', id: 'reasoning.example' }, { action: 'NOOP', id: 'reasoning.example' }] },
  ]) test(`rejects malformed extraction without profile or memory effects: ${JSON.stringify(patch)}`, async () => {
    const f = await fixture()
    const before = await f.repository.load('user-a')
    let calls = 0; let embeddings = 0
    f.deps.ai.complete = async () => { calls++; return JSON.stringify({ ...extraction, ...patch }) }
    f.deps.embeddings.embed = async () => { embeddings++; throw new Error('must not embed malformed extraction') }
    await expect(f.service.afterReview({ userId: 'user-a', session: session() })).rejects.toThrow('画像提取失败')
    expect(await f.repository.load('user-a')).toEqual(before)
    expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toEqual([])
    expect(calls).toBe(2)
    expect(embeddings).toBe(0)
  })

  test('retries a malformed extraction then writes valid profile and memory exactly once', async () => {
    const f = await fixture()
    let calls = 0
    f.deps.ai.complete = async () => JSON.stringify(++calls === 1 ? { ...extraction, avg_score: '7' } : extraction)
    await f.service.afterReview({ userId: 'user-a', session: session() })
    expect(calls).toBe(2)
    expect((await f.repository.load('user-a')).stats.total_sessions).toBe(1)
    expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toHaveLength(2)
  })

  for (const failure of ['embedding', 'storage', 'partial', 'nan', 'dimension'] as const) {
    test(`recovers from ${failure} failure without applying the profile twice`, async () => {
      const f = await fixture(); f.fail(failure)
      const input = { userId: 'user-a', session: session() }
      await expect(f.service.afterReview(input)).rejects.toThrow()
      const before = await f.repository.load('user-a')
      expect(before.stats.total_sessions).toBe(1)
      expect(before._pending_memory?.['session-1']).toBeDefined()
      expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toHaveLength(0)
      f.fail('none')
      // Reload the saved file through a fresh repository and service.
      const restarted = new ProfileService({ ...f.deps, repository: new FileCandidateProfileRepository(f.root) })
      expect(await restarted.afterReview(input)).toEqual({ extraction, needsRetry: false })
      const after = await f.repository.load('user-a')
      expect(after.stats).toEqual(before.stats)
      expect(after.topic_mastery).toEqual(before.topic_mastery)
      expect(after.weak_points).toEqual(before.weak_points)
      expect(after._pending_memory?.['session-1']).toBeUndefined()
      const rows = await f.vectors.listProfileMemories({ userId: 'user-a' })
      expect(rows).toHaveLength(2)
      const source = await f.sessions.get('session-1', 'user-a')
      const sourceTime = new Date(source!.created_at.replace(' ', 'T') + 'Z').toISOString()
      expect(rows.map(row => row.createdAt)).toEqual([sourceTime, sourceTime])
      await restarted.afterReview(input)
      expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toHaveLength(2)
      expect(f.calls()).toBe(1)
    })
  }

  test('replays safely if vectors commit but clearing the pending marker fails', async () => {
    const f = await fixture()
    const repository: CandidateProfileRepository = {
      load: f.repository.load.bind(f.repository), save: f.repository.save.bind(f.repository),
      async update(userId, mutate) {
        return f.repository.update(userId, async profile => {
          const wasPending = Boolean(profile._pending_memory?.['session-1'])
          const result = await mutate(profile)
          if (wasPending && !profile._pending_memory?.['session-1']) throw new Error('synthetic acknowledgement failure')
          return result
        })
      },
    }
    await expect(new ProfileService({ ...f.deps, repository }).afterReview({ userId: 'user-a', session: session() })).rejects.toThrow('acknowledgement')
    const first = await f.vectors.listProfileMemories({ userId: 'user-a' })
    expect(first).toHaveLength(2)
    await f.service.afterReview({ userId: 'user-a', session: session() })
    expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toEqual(first)
    expect((await f.repository.load('user-a')).stats.total_sessions).toBe(1)
    expect(f.calls()).toBe(1)
  })

  test('pins failed extractions beyond the normal cache limit and hides pending data from the profile response', async () => {
    const f = await fixture(); f.fail('storage')
    await expect(f.service.afterReview({ userId: 'user-a', session: session() })).rejects.toThrow()
    await f.repository.update('user-a', profile => {
      const cache = profile.session_extractions as Record<string, unknown>
      for (let index = 0; index < 110; index++) cache[`old-${index}`] = { session_summary: 'old' }
    })
    f.fail('none')
    await f.sessions.create({ userId: 'user-a', sessionId: 'new-session', mode: 'topic_drill' })
    await f.service.afterReview({ userId: 'user-a', session: session('new-session') })
    const before = await f.repository.load('user-a')
    expect((before.session_extractions as Record<string, unknown>)['session-1']).toEqual(extraction)
    expect(Object.keys(before.session_extractions as object).length).toBeLessThanOrEqual(101)
    const publicProfile = await f.service.get({ userId: 'user-a', requestId: 'get', signal: new AbortController().signal })
    expect(publicProfile).not.toHaveProperty('_pending_memory')
    await f.service.afterReview({ userId: 'user-a', session: session() })
    expect((await f.repository.load('user-a')).stats).toEqual(before.stats)
    await f.service.afterReview({ userId: 'user-a', session: session() })
    expect((await f.repository.load('user-a')).stats).toEqual(before.stats)
    expect(f.calls()).toBe(2)
  })

  test('S-11d: DELETE reports the committed session deletion even when profile.json is corrupt', async () => {
    const f = await fixture()
    await f.sessions.create({ userId: 'user-a', sessionId: 'keep', mode: 'topic_drill' })
    await f.repository.save('user-a', defaultProfile())
    const path = join(f.root, 'users', 'user-a', 'profile', 'profile.json')
    await writeFile(path, '{broken')
    const app = boundaryApp({ interview: deletionService(f), profile: f.service })
    const remove = () => app.request('/api/interview/session/session-1', { method: 'DELETE', headers: jsonHeaders })
    const response = await remove()
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(await f.sessions.get('session-1', 'user-a')).toBeUndefined()
    expect(await f.sessions.get('keep', 'user-a')).toBeDefined()
    expect(await readFile(path, 'utf8')).toBe('{broken')
    await f.repository.save('user-a', defaultProfile())
    expect((await remove()).status).toBe(404)
  })

  test('S-11d: a failed SQLite deletion leaves the pending projection intact', async () => {
    const f = await fixture()
    f.fail('storage')
    await expect(f.service.afterReview({ userId: 'user-a', session: session() })).rejects.toThrow('storage outage')
    const db = new Database(f.path)
    try { db.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'delete failed'); END") }
    finally { db.close() }
    const request = { requestId: 'delete', userId: 'user-a', signal: new AbortController().signal }
    await expect(deletionService(f).delete(request, 'session-1')).rejects.toThrow('delete failed')
    expect(await f.sessions.get('session-1', 'user-a')).toBeDefined()
    expect((await f.repository.load('user-a'))._pending_memory?.['session-1']).toBeDefined()
  })

  test('S-11d: deleting a session discards only its pending projection and a late retry never embeds it', async () => {
    const f = await fixture()
    await f.sessions.create({ userId: 'user-a', sessionId: 'keep', mode: 'topic_drill' })
    f.fail('storage')
    for (const id of ['session-1', 'keep']) {
      await expect(f.service.afterReview({ userId: 'user-a', session: session(id) })).rejects.toThrow('storage outage')
    }
    const before = await f.repository.load('user-a')
    expect(before._pending_memory?.['session-1']).toBeDefined()
    const interview = deletionService(f)
    const request = { requestId: 'delete', userId: 'user-a', signal: new AbortController().signal }
    const update = f.repository.update.bind(f.repository)
    f.repository.update = async () => { throw new Error('temporary file failure') }
    expect(await interview.delete(request, 'session-1')).toEqual({ ok: true })
    expect(await f.sessions.get('session-1', 'user-a')).toBeUndefined()
    expect((await f.repository.load('user-a'))._pending_memory).toEqual(before._pending_memory)
    await expect(interview.delete(request, 'session-1')).rejects.toThrow('temporary file failure')
    f.repository.update = update
    expect(await interview.delete(request, 'session-1')).toEqual({ ok: true })
    await expect(interview.delete(request, 'session-1')).rejects.toThrow('Session not found')
    const after = await f.repository.load('user-a')
    expect(after._pending_memory).toEqual({ keep: before._pending_memory!.keep })
    expect(after.stats).toEqual(before.stats)

    // Restore a pre-delete JSON snapshot to simulate a crash between SQLite commit and file cleanup.
    await f.repository.save('user-a', before)
    f.fail('none')
    f.deps.embeddings.embed = async () => { throw new Error('deleted text must not reach the provider') }
    await f.service.afterReview({ userId: 'user-a', session: session() })
    expect((await f.repository.load('user-a'))._pending_memory).toEqual(after._pending_memory)
    expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toEqual([])
    expect(f.calls()).toBe(2)
  })

  test('S-11d: a delete while projection is embedding cannot restore the vectors', async () => {
    const f = await fixture()
    const entered = gate(); const release = gate()
    f.deps.embeddings.embed = async (context, texts) => {
      if (context.requestId.includes('memory-write')) { entered.resolve(); await release.promise }
      return texts.map(() => Float32Array.from([1, 0]))
    }
    const projecting = f.service.afterReview({ userId: 'user-a', session: session() })
    await entered.promise
    try { expect(await f.sessions.delete('session-1', 'user-a')).toBeTrue() } finally { release.resolve() }
    await projecting
    expect((await f.repository.load('user-a'))._pending_memory).toBeUndefined()
    const db = new Database(f.path)
    try { expect(db.query('SELECT count(*) AS n FROM memory_vectors').get()).toEqual({ n: 0 }) } finally { db.close() }
  })

  test('keeps pending snapshots intact when merging portable profiles', async () => {
    const f = await fixture(); f.fail('storage')
    await expect(f.service.afterReview({ userId: 'user-a', session: session() })).rejects.toThrow()
    const pending = await f.repository.load('user-a')
    const imported = mergeProfiles(defaultProfile(), pending)
    expect(imported._pending_memory).toEqual(pending._pending_memory)
    const conflicting = structuredClone(pending)
    conflicting._pending_memory!['session-1']!.entries[0]!.content = 'conflicting archive'
    ;(conflicting.session_extractions as Record<string, unknown>)['session-1'] = { session_summary: 'conflicting' }
    const merged = mergeProfiles(pending, conflicting)
    expect(merged._pending_memory).toEqual(pending._pending_memory)
    expect((merged.session_extractions as Record<string, unknown>)['session-1']).toEqual(extraction)
    const completed = structuredClone(pending); delete completed._pending_memory
    expect(mergeProfiles(completed, conflicting)._pending_memory).toBeUndefined()
  })

  test('rejects an extraction missing required arrays without changing the profile', async () => {
    const f = await fixture()
    f.deps.ai.complete = async () => JSON.stringify({ avg_score: 7 })
    f.deps.embeddings.embed = async () => { throw new Error('unconfigured') }
    await expect(f.service.afterReview({ userId: 'user-a', session: session() })).rejects.toThrow('画像提取失败')
    expect((await f.repository.load('user-a')).stats.total_sessions).toBe(0)
    expect((await f.repository.load('user-a'))._pending_memory).toBeUndefined()
    expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toHaveLength(0)
  })

  test('does not apply an invalid extraction after either retry', async () => {
    const f = await fixture(); f.fail('storage')
    let calls = 0
    f.deps.ai.complete = async () => { calls++; return '{}' }
    const input = { userId: 'user-a', session: session() }
    await expect(f.service.afterReview(input)).rejects.toThrow()
    expect((await f.repository.load('user-a')).stats.total_sessions).toBe(0)
    expect((await f.repository.load('user-a'))._pending_memory).toBeUndefined()
    expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toHaveLength(0)
    expect(calls).toBe(2)
  })

  for (const mode of ['topic_drill', 'jd_prep', 'resume', 'recording'] as const) {
    test(`${mode}: HTTP retry preserves the saved review and completes only the failed profile work`, async () => {
      const f = await fixture(false)
      const { sessions } = f
      const saved = { ...session(), mode }
      await sessions.create({ sessionId: saved.session_id, userId: saved.user_id, mode, topic: saved.topic!, questions: saved.questions })
      await sessions.saveReview({ sessionId: saved.session_id, userId: saved.user_id, review: saved.review!, scores: saved.scores, overall: saved.overall })
      const queued: TaskRecord[] = []
      const tasks: InterviewDependencies['tasks'] = {
        async enqueue(input) { const task: TaskRecord = { task_id: input.taskId, user_id: input.userId, type: input.type, payload: input.payload, status: 'pending', result: null, error: null, attempts: 0, created_at: '', updated_at: '' }; queued.push(task); return task },
        async get() { return undefined },
      }
      let reviewCalls = 0
      const ai: InterviewDependencies['ai'] = { async complete() { reviewCalls++; throw new Error('Must not regenerate saved review') }, async *stream() {} }
      const interview = new InterviewService({
        sessions, tasks, ai, profile: f.service,
        states: unavailable as InterviewDependencies['states'], ids: { next: () => 'unused' },
        resume: unavailable as InterviewDependencies['resume'], knowledge: unavailable as InterviewDependencies['knowledge'],
        knowledgeStore: unavailable as InterviewDependencies['knowledgeStore'], settings: unavailable as InterviewDependencies['settings'],
      })
      const recording = new RecordingService({ sessions, tasks, ai, profile: f.service, ids: { next: () => 'unused' }, transcription: { async transcribe() { throw new Error('Must not transcribe') } } })
      const run = (task: TaskRecord) => mode === 'recording' ? recording.runAnalysisTask(task) : interview.runReviewTask(task)
      // First post-review attempt fails. The actual handler must expose the existing retry flag.
      f.fail('storage')
      await run({ task_id: saved.session_id, user_id: saved.user_id, type: `${mode}_review`, payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 1, created_at: '', updated_at: '' })
      expect((await sessions.get(saved.session_id, saved.user_id))?.meta.profile_extract_failed).toBeTrue()
      const before = await f.repository.load(saved.user_id)
      const app = boundaryApp({ interview, profile: f.service })
      const url = `/api/interview/review/${saved.session_id}/generate`
      expect((await app.request(url, { method: 'POST' })).status).toBe(401)
      f.fail('none')
      const response = await app.request(url, { method: 'POST', headers: jsonHeaders })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ status: 'pending' })
      expect(queued).toHaveLength(1)
      expect(queued[0]!.payload.profile_only).toBeTrue()
      await run(queued[0]!)
      const after = await sessions.get(saved.session_id, saved.user_id)
      expect(after).toMatchObject({ status: 'reviewed', review: saved.review, scores: saved.scores, meta: { profile_extract_failed: false } })
      expect((await f.repository.load(saved.user_id)).stats).toEqual(before.stats)
      expect(await f.vectors.listProfileMemories({ userId: saved.user_id })).toHaveLength(2)
      expect(f.calls()).toBe(1)
      expect(reviewCalls).toBe(0)
      const duplicate = await app.request(url, { method: 'POST', headers: jsonHeaders })
      expect(await duplicate.json()).toMatchObject({ status: 'done' })
      expect(queued).toHaveLength(1)
    })
  }

  test('concurrent processing applies a session only once', async () => {
    const f = await fixture()
    await Promise.all([f.service.afterReview({ userId: 'user-a', session: session() }), f.service.afterReview({ userId: 'user-a', session: session() })])
    expect((await f.repository.load('user-a')).stats.total_sessions).toBe(1)
    expect((await f.repository.load('user-a')).weak_points[0]?.sr?.repetitions).toBe(1)
    expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toHaveLength(2)
  })

  test('replaces only the intended session and rolls back the whole replacement on an insert failure', async () => {
    const f = await fixture()
    await f.sessions.create({ userId: 'user-a', sessionId: 'other', mode: 'topic_drill' })
    await f.sessions.create({ userId: 'user-b', sessionId: 'other-user', mode: 'topic_drill' })
    const entry: ProfileMemoryEntry = { chunkType: 'insight', content: 'old', sessionId: 'session-1', embedding: Float32Array.from([1, 0]), createdAt: '2026-01-01T00:00:00Z' }
    await f.vectors.appendProfileMemories({ userId: 'user-a', entries: [entry, { ...entry, sessionId: 'other' }] })
    await f.vectors.appendProfileMemories({ userId: 'user-b', entries: [{ ...entry, sessionId: 'other-user' }] })
    await f.vectors.replaceChunks({ userId: 'user-a', chunkType: 'personal_document_chunk', chunks: [{ content: 'document', source: 'doc', embedding: entry.embedding }] })
    const db = new Database(f.path)
    try {
      db.exec("CREATE TRIGGER fail_memory_insert BEFORE INSERT ON memory_vectors WHEN NEW.content = 'fail' BEGIN SELECT RAISE(ABORT, 'synthetic insert failure'); END")
      await expect(f.vectors.replaceSessionMemories({ userId: 'user-a', sessionId: 'session-1', entries: [{ ...entry, content: 'new' }, { ...entry, content: 'fail' }] })).rejects.toThrow()
      expect((await f.vectors.listProfileMemories({ userId: 'user-a' })).map(row => row.content)).toEqual(['old', 'old'])
      await f.vectors.replaceSessionMemories({ userId: 'user-a', sessionId: 'session-1', entries: [{ ...entry, content: 'new' }] })
      expect((await f.vectors.listProfileMemories({ userId: 'user-a' })).map(row => row.content).sort()).toEqual(['new', 'old'])
      expect((await f.vectors.listProfileMemories({ userId: 'user-b' }))[0]?.content).toBe('old')
      expect(await f.vectors.listChunks('user-a', 'personal_document_chunk')).toHaveLength(1)
    } finally { db.close() }
  })

  test('batches session_summary and insight without writing weak_point vectors', async () => {
    const f = await fixture()
    const embedCalls: Array<{ requestId: string; texts: readonly string[] }> = []
    const originalEmbed = f.deps.embeddings.embed.bind(f.deps.embeddings)
    f.deps.embeddings.embed = async (context, texts) => {
      embedCalls.push({ requestId: context.requestId, texts: [...texts] })
      return originalEmbed(context, texts)
    }
    await f.service.afterReview({ userId: 'user-a', session: session() })
    const rows = await f.vectors.listProfileMemories({ userId: 'user-a' })
    expect(rows.map(row => row.chunkType)).toEqual(['session_summary', 'insight'])
    expect(embedCalls).toHaveLength(2)
    expect(embedCalls[0]!.requestId).toContain('profile-update')
    expect(embedCalls[1]!.requestId).toContain('memory-write')
    expect(embedCalls[1]!.texts).toHaveLength(2)
  })

  test('skips weak_point entries when retrying legacy pending snapshots and clears legacy rows', async () => {
    const f = await fixture()
    await f.sessions.create({ userId: 'user-a', sessionId: 'session-2', mode: 'topic_drill' })
    const createdAt = '2026-01-01T00:00:00.000Z'
    const stored = defaultProfile()
    stored.session_extractions = { 'session-1': extraction, 'session-2': { weak_points: [{ point: 'legacy only' }] } }
    stored._pending_memory = {
      'session-1': {
        createdAt,
        entries: [
          { chunkType: 'session_summary', content: 'Legacy summary', topic: 'python', metadata: { mode: 'topic_drill' } },
          { chunkType: 'insight', content: 'Legacy insight', topic: 'python', metadata: { mode: 'topic_drill' } },
          { chunkType: 'weak_point', content: 'Legacy weak point', topic: 'python', metadata: { source: 'observed' } },
        ],
      },
      'session-2': {
        createdAt,
        entries: [{ chunkType: 'weak_point', content: 'Only weak point', topic: 'python', metadata: { source: 'observed' } }],
      },
    }
    await f.repository.save('user-a', stored)
    await f.vectors.appendProfileMemories({ userId: 'user-a', entries: [
      { chunkType: 'weak_point', content: 'Stale row 1', topic: 'python', sessionId: 'session-1', embedding: Float32Array.from([1, 0]), createdAt },
      { chunkType: 'weak_point', content: 'Stale row 2', topic: 'python', sessionId: 'session-2', embedding: Float32Array.from([1, 0]), createdAt },
    ] })
    const embedCalls: string[][] = []
    const originalEmbed = f.deps.embeddings.embed.bind(f.deps.embeddings)
    f.deps.embeddings.embed = async (context, texts) => {
      embedCalls.push([...texts])
      return originalEmbed(context, texts)
    }

    await f.service.afterReview({ userId: 'user-a', session: session('session-1') })
    await f.service.afterReview({ userId: 'user-a', session: session('session-2') })

    expect(embedCalls).toEqual([['Legacy summary', 'Legacy insight']])
    const rows = await f.vectors.listProfileMemories({ userId: 'user-a' })
    expect(rows.map(row => ({ chunkType: row.chunkType, content: row.content }))).toEqual([
      { chunkType: 'session_summary', content: 'Legacy summary' },
      { chunkType: 'insight', content: 'Legacy insight' },
    ])
    expect(await f.vectors.listProfileMemories({ userId: 'user-a', chunkTypes: ['weak_point'] })).toEqual([])
    expect((await f.repository.load('user-a'))._pending_memory).toBeUndefined()
  })
})

function gate() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}
async function waitUntil(predicate: () => Promise<boolean>) {
  const deadline = Date.now() + 2_000
  while (!await predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for replacement task')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

for (const mode of ['resume', 'recording'] as const) {
  for (const profileOnly of [false, true]) {
    for (const implementation of ['real', 'ignores-cancellation', 'late-error'] as const) {
      test(`lease takeover protects ${mode} review/profile writes (profileOnly=${profileOnly}, ${implementation})`, async () => {
        const f = await fixture()
        const sessions = new BunInterviewSessionRepository(f.path); sessions.initialize()
        let now = Date.UTC(2026, 9, 13)
        const oldRepo = new BunTaskRepository(f.path, () => new Date(now)); oldRepo.initialize()
        const newRepo = new BunTaskRepository(f.path, () => new Date(now)); newRepo.initialize()
        // Keep the heartbeat out of the way: writes must recheck ownership themselves.
        const oldQueue = new PersistentTaskQueue(oldRepo, { owner: 'old', leaseDurationMs: 60_000, heartbeatIntervalMs: 20_000 })
        const newQueue = new PersistentTaskQueue(newRepo, { owner: 'new', leaseDurationMs: 60_000, heartbeatIntervalMs: 20_000 })
        const entered = gate(); const release = gate(); const finished = gate()
        let oldContext: RequestContext | undefined
        let calls = 0
        const extract = async (context?: RequestContext) => {
          const isOld = ++calls === 1
          if (isOld) {
            oldContext = context
            entered.resolve()
            await release.promise
            if (implementation === 'late-error') throw new Error('late old extraction failure')
          }
          return { ...extraction, avg_score: isOld ? 2 : 9, session_summary: isOld ? 'stale extraction' : 'fresh extraction' }
        }
        f.deps.ai.complete = async context => JSON.stringify(await extract(context))
        const profile: CandidateProfilePort = implementation === 'real' ? f.service : {
          async summary() { return '' }, async targetRole() { return '' }, async updateTargetRole() {},
          afterReview: async ({ context }) => ({ extraction: await extract(context), needsRetry: false }),
        }
        let reviews = 0
        const ai: InterviewDependencies['ai'] = {
          async complete() {
            const summary = ++reviews === 1 ? 'old review' : 'fresh review'
            return mode === 'resume' ? summary : JSON.stringify({ topics_covered: [], overall: { avg_score: 9, summary } })
          }, async *stream() {},
        }
        const interview = new InterviewService({
          sessions, tasks: oldQueue, ai, profile,
          states: { async load() { return { messages: [], eval_history: [], resume_context: '' } } } as unknown as InterviewDependencies['states'],
          ids: { next: () => 'unused' }, resume: unavailable as InterviewDependencies['resume'],
          knowledge: unavailable as InterviewDependencies['knowledge'], knowledgeStore: unavailable as InterviewDependencies['knowledgeStore'],
          settings: unavailable as InterviewDependencies['settings'],
        })
        const recording = new RecordingService({ sessions, tasks: oldQueue, ai, profile, ids: { next: () => 'unused' }, transcription: { async transcribe() { return '' } } })
        const run = (task: TaskRecord) => mode === 'resume' ? interview.runReviewTask(task) : recording.runAnalysisTask(task)
        oldQueue.register('review', async task => { try { return await run(task) } finally { finished.resolve() } })
        newQueue.register('review', run)
        try {
          await sessions.create({ sessionId: 'lease-review', userId: 'user-a', mode, meta: { recording_mode: 'solo', source_transcript: 'interview transcript' } })
          if (profileOnly) await sessions.saveReview({ sessionId: 'lease-review', userId: 'user-a', review: 'saved review' })
          await oldRepo.upsert({ taskId: 'lease-review', userId: 'user-a', type: 'review', payload: { profile_only: profileOnly } })
          await oldQueue.start()
          await entered.promise
          expect(oldContext).toBeDefined()
          now += 60_001
          await newQueue.start()
          await waitUntil(async () => (await newRepo.get('lease-review', 'user-a'))?.status === 'done')
          const fresh = await sessions.get('lease-review', 'user-a')
          const freshProfile = await f.repository.load('user-a')
          const freshMemories = await f.vectors.listProfileMemories({ userId: 'user-a' })
          expect(fresh?.meta.profile_extract_failed).toBeFalse()
          if (!profileOnly) expect(fresh?.review).toContain('fresh review')
          expect(oldContext!.signal.aborted).toBeFalse()
          release.resolve()
          await finished.promise
          expect(oldContext!.signal.aborted).toBeTrue()
          expect(await sessions.get('lease-review', 'user-a')).toEqual(fresh)
          expect(await f.repository.load('user-a')).toEqual(freshProfile)
          expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toEqual(freshMemories)
          expect(await oldRepo.get('lease-review', 'user-a')).toMatchObject({ status: 'done', attempts: 2 })
        } finally {
          release.resolve()
          oldQueue.stop(); newQueue.stop()
          // Let the old queue finish its owner-checked failure acknowledgement.
          await new Promise(resolve => setTimeout(resolve, 5))
          oldRepo.close(); newRepo.close(); sessions.close()
        }
      })
    }
  }
}

for (const operation of ['profile-update', 'memory-write']) {
  test(`cancellation during ${operation} preserves profile and memory state`, async () => {
    const f = await fixture()
    const controller = new AbortController()
    const entered = gate(); const release = gate()
    f.deps.embeddings.embed = async (context, texts) => {
      if (context.requestId.includes(operation)) {
        expect(context.signal).toBe(controller.signal)
        entered.resolve()
        await release.promise // Simulate a provider that ignores cancellation.
      }
      return texts.map(() => Float32Array.from([1, 0]))
    }
    const pending = f.service.afterReview({ userId: 'user-a', session: session(), context: { requestId: 'task', userId: 'user-a', signal: controller.signal } })
      .then(() => undefined, error => error)
    await entered.promise
    const before = await f.repository.load('user-a')
    const memories = await f.vectors.listProfileMemories({ userId: 'user-a' })
    controller.abort(new Error('lease lost'))
    release.resolve()
    expect(await pending).toMatchObject({ message: 'lease lost' })
    expect(await f.repository.load('user-a')).toEqual(before)
    expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toEqual(memories)
  })
}

test('rechecks cancellation after waiting for the profile repository lock', async () => {
  const f = await fixture()
  const controller = new AbortController()
  const entered = gate(); const release = gate()
  const repository: CandidateProfileRepository = {
    load: f.repository.load.bind(f.repository), save: f.repository.save.bind(f.repository),
    update(userId, mutate) {
      return f.repository.update(userId, async profile => {
        entered.resolve()
        await release.promise
        return mutate(profile)
      })
    },
  }
  const before = await f.repository.load('user-a')
  const pending = new ProfileService({ ...f.deps, repository }).afterReview({
    userId: 'user-a', session: session(), context: { requestId: 'task', userId: 'user-a', signal: controller.signal },
  }).then(() => undefined, error => error)
  await entered.promise
  controller.abort(new Error('lease lost'))
  release.resolve()
  expect(await pending).toMatchObject({ message: 'lease lost' })
  expect(await f.repository.load('user-a')).toEqual(before)
  expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toEqual([])
})

describe('embedding failure compensation and retry reconciliation', () => {
  type EmbedFailureMode = 'none' | 'throw' | 'partial' | 'nan' | 'dimension' | 'zero'

  function semanticVector(value: string): Float32Array {
    if (/GIL|全局解释器锁|解释器锁/i.test(value)) return Float32Array.from([1, 0, 0, 0])
    if (/索引|SQL\s*优化|查询计划/i.test(value)) return Float32Array.from([0, 1, 0, 0])
    if (/事务|隔离级别/i.test(value)) return Float32Array.from([0, 0, 1, 0])
    return Float32Array.from([0, 0, 0, 1])
  }

  async function reconcileFixture(options: { replies: Array<Record<string, unknown>>; topics?: TopicMap; vectorFor?: (text: string) => Float32Array }) {
    const root = await mkdtemp(join(tmpdir(), 'techspar-reconcile-'))
    const path = join(root, 'test.db')
    const repository = new FileCandidateProfileRepository(root)
    const sessions = new BunInterviewSessionRepository(path); sessions.initialize()
    const vectors = new BunKnowledgeVectorRepository(path); vectors.initialize()
    cleanups.push(async () => { sessions.close(); vectors.close(); await rm(root, { recursive: true, force: true }) })
    const queue = options.replies.map(item => JSON.stringify(item))
    let llmCalls = 0
    const embedCalls: Array<{ requestId: string; texts: string[] }> = []
    let updateFailure: EmbedFailureMode = 'none'
    let reconcileFailure: EmbedFailureMode = 'none'
    let memoryWriteFailure: EmbedFailureMode | 'storage' = 'none'
    const vectorFn = options.vectorFor ?? semanticVector

    function applyEmbedMode(mode: EmbedFailureMode, texts: readonly string[]): Float32Array[] {
      if (mode === 'throw') throw new Error('synthetic embedding outage')
      if (mode === 'partial') return texts.length > 1 ? [vectorFn(texts[0]!)] : []
      if (mode === 'nan') return texts.map(() => Float32Array.from([NaN, 0, 0, 0]))
      if (mode === 'dimension') return texts.map((_, index) => Float32Array.from(index ? [1, 0] : [1, 0, 0, 0]))
      if (mode === 'zero') return texts.map(() => Float32Array.from([0, 0, 0, 0]))
      return texts.map(vectorFn)
    }

    const deps: ProfileDependencies = {
      repository,
      sessions,
      vectors: {
        appendProfileMemories: vectors.appendProfileMemories.bind(vectors),
        listProfileMemories: vectors.listProfileMemories.bind(vectors),
        async replaceSessionMemories(input) {
          if (memoryWriteFailure === 'storage') throw new Error('synthetic storage outage')
          await vectors.replaceSessionMemories(input)
        },
      },
      ai: {
        async complete() {
          llmCalls += 1
          const next = queue.shift()
          if (!next) throw new Error('Unexpected LLM extraction call')
          return next
        },
        async *stream() {},
      },
      embeddings: {
        async embed(context, texts) {
          embedCalls.push({ requestId: context.requestId, texts: [...texts] })
          if (context.requestId.includes('profile-update')) return applyEmbedMode(updateFailure, texts)
          if (context.requestId.includes('profile-reconcile')) return applyEmbedMode(reconcileFailure, texts)
          if (context.requestId.includes('memory-write')) return applyEmbedMode(memoryWriteFailure === 'storage' ? 'none' : memoryWriteFailure, texts)
          return texts.map(vectorFn)
        },
        async signature() { return 'synthetic' },
        reset() {},
      },
      tasks: {} as ProfileDependencies['tasks'],
      resume: {} as ProfileDependencies['resume'],
      knowledgeStore: {
        async loadTopics() { return options.topics ?? {} },
        async saveTopics() {},
        async ensureTopic() {},
        async listCore() { return [] },
        async writeCore() {},
        async deleteCore() { return false },
        async readHighFrequency() { return '' },
        async writeHighFrequency() {},
      },
    }
    const service = new ProfileService(deps)
    return {
      root, path, repository, sessions, vectors, deps, service,
      llmCalls: () => llmCalls,
      embedCalls,
      setUpdateFailure: (mode: EmbedFailureMode) => { updateFailure = mode },
      setReconcileFailure: (mode: EmbedFailureMode) => { reconcileFailure = mode },
      setMemoryWriteFailure: (mode: EmbedFailureMode | 'storage') => { memoryWriteFailure = mode },
    }
  }

  function makeSession(overrides: Partial<InterviewSession> = {}): InterviewSession {
    return {
      ...session(overrides.session_id ?? 'session-1'),
      created_at: '2026-04-01T10:00:00.000Z',
      updated_at: '2026-04-01T10:00:00.000Z',
      ...overrides,
    }
  }

  for (const mode of ['throw', 'partial', 'nan', 'dimension', 'zero'] as const) {
    test(`S-8: tags new points on ${mode} embedding batch, flags retry even if memory projection succeeds, and merges on HTTP retry`, async () => {
      const day1 = '2026-04-01T10:00:00.000Z'
      const day2 = '2026-04-02T10:00:00.000Z'
      const day3 = '2026-04-03T10:00:00.000Z'
      const initialSr = sm2Update(sm2Update({}, 3, new Date(day1)), 7, new Date(day2))
      const reply = {
        session_summary: '全局解释器锁与 SQL 优化复盘',
        weak_points: [{ point: '全局解释器锁原理', topic: 'python', score: 4 }],
        strong_points: [{ point: 'SQL 优化思路清晰', topic: 'database' }],
        behavior_signals: [],
        avg_score: 4,
      }
      const f = await reconcileFixture({ replies: [reply] })
      const initial = defaultProfile()
      initial.weak_points = [{
        point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: day1, last_seen: day2, times_seen: 1, improved: false,
        sr: initialSr, sr_baseline: {},
        history: [
          { date: day1, event: 'reviewed', session_id: 'old-1', score: 3, evidence: 'GIL', sm2: true, negative_evidence: true },
          { date: day2, event: 'reviewed', session_id: 'old-2', score: 7, evidence: 'GIL (7/10)', sm2: true },
        ],
      }]
      initial.strong_points = [{ point: 'SQL 索引调优', topic: 'database', first_seen: day1 }]
      await f.repository.save('user-a', initial)

      const saved = makeSession({
        session_id: 'fail-s1',
        created_at: day3,
        questions: [{ id: 1, question: '全局解释器锁原理', focus_area: '全局解释器锁原理', difficulty: 3 }],
        scores: [{ question_id: 1, score: 4 }],
        overall: { avg_score: 4 },
      })
      await f.sessions.create({ sessionId: saved.session_id, userId: saved.user_id, mode: saved.mode, topic: saved.topic!, questions: saved.questions })
      await f.sessions.saveReview({ sessionId: saved.session_id, userId: saved.user_id, review: saved.review!, scores: saved.scores, overall: saved.overall })
      const queued: TaskRecord[] = []
      const tasks: InterviewDependencies['tasks'] = {
        async enqueue(input) {
          const task: TaskRecord = { task_id: input.taskId, user_id: input.userId, type: input.type, payload: input.payload, status: 'pending', result: null, error: null, attempts: 0, created_at: '', updated_at: '' }
          queued.push(task)
          return task
        },
        async get() { return undefined },
      }
      const interview = new InterviewService({
        sessions: f.sessions, tasks,
        ai: { async complete() { throw new Error('Must not regenerate review') }, async *stream() {} },
        profile: f.service,
        states: unavailable as InterviewDependencies['states'],
        ids: { next: () => 'unused' },
        resume: unavailable as InterviewDependencies['resume'],
        knowledge: unavailable as InterviewDependencies['knowledge'],
        knowledgeStore: unavailable as InterviewDependencies['knowledgeStore'],
        settings: unavailable as InterviewDependencies['settings'],
      })

      // profile-update fails, while memory-write succeeds immediately (transient outage).
      f.setUpdateFailure(mode)
      f.setMemoryWriteFailure('none')
      await interview.runReviewTask({ task_id: saved.session_id, user_id: saved.user_id, type: 'drill_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 1, created_at: '', updated_at: '' })

      const afterFail = await f.repository.load('user-a')
      expect(afterFail.weak_points).toHaveLength(2)
      expect(afterFail.weak_points[1]).toMatchObject({ point: '全局解释器锁原理', needs_reconcile: ['fail-s1'] })
      expect(afterFail.strong_points).toHaveLength(2)
      expect(afterFail.strong_points[1]).toMatchObject({ point: 'SQL 优化思路清晰', needs_reconcile: ['fail-s1'] })
      expect(afterFail._pending_memory).toBeUndefined()
      expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toHaveLength(2)
      expect((await f.sessions.get('fail-s1', 'user-a'))?.meta.profile_extract_failed).toBeTrue()

      // Retry through real HTTP route.
      f.setUpdateFailure('none')
      const app = boundaryApp({ interview, profile: f.service })
      const response = await app.request('/api/interview/review/fail-s1/generate', { method: 'POST', headers: jsonHeaders })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ status: 'pending' })
      expect(queued).toHaveLength(1)
      expect(queued[0]!.payload.profile_only).toBeTrue()

      await interview.runReviewTask(queued[0]!)

      const afterRetry = await f.repository.load('user-a')
      const failDate = (await f.sessions.get('fail-s1', 'user-a'))!.created_at
      const expectedFailIso = new Date(failDate.includes('T') ? failDate : failDate.replace(' ', 'T') + 'Z').toISOString()
      expect(afterRetry.weak_points).toHaveLength(1)
      expect(afterRetry.weak_points[0]).toMatchObject({
        point: 'GIL 机制',
        topic: 'python',
        times_seen: 2,
        improved: false,
        first_seen: day1,
        sr: sm2Update(initialSr, 4, new Date(expectedFailIso)),
      })
      expect(afterRetry.weak_points[0]!.needs_reconcile).toBeUndefined()
      expect(afterRetry.strong_points).toHaveLength(1)
      expect(afterRetry.strong_points[0]).toMatchObject({ point: 'SQL 索引调优', first_seen: day1 })
      expect(afterRetry.strong_points[0]!.needs_reconcile).toBeUndefined()
      expect(afterRetry.stats.total_sessions).toBe(1)
      expect((await f.sessions.get('fail-s1', 'user-a'))?.meta.profile_extract_failed).toBeFalse()
      expect(f.llmCalls()).toBe(1)

      // Duplicate HTTP click is now a no-op returning done.
      const again = await app.request('/api/interview/review/fail-s1/generate', { method: 'POST', headers: jsonHeaders })
      expect(await again.json()).toMatchObject({ status: 'done' })
      expect(queued).toHaveLength(1)
    })
  }

  test('distinguishes empty embedding text list from embedding failure', async () => {
    const f = await reconcileFixture({
      replies: [{ session_summary: '无知识点摘要', weak_points: [], strong_points: [], behavior_signals: [] }],
    })
    f.setUpdateFailure('throw')
    const result = await f.service.afterReview({
      userId: 'user-a',
      session: makeSession({ session_id: 'empty-texts', questions: [], scores: [] }),
    })
    expect(result.needsRetry).toBeFalse()
    expect(f.embedCalls.some(call => call.requestId.includes('profile-update'))).toBeFalse()
  })

  test('resume and copilot callers preserve resume metrics and retry flags through their respective services', async () => {
    const resumeReply = {
      session_summary: '简历复盘',
      weak_points: [{ point: '全局解释器锁原理', topic: 'python' }],
      strong_points: [],
      behavior_signals: [],
      avg_score: 7.4,
      dimension_scores: { technical_depth: 8, project_articulation: 7, communication: 7.5, problem_solving: 7 },
    }
    const copilotReply = {
      session_summary: 'Copilot 复盘',
      weak_points: [{ point: '解释器锁机制', topic: 'python' }],
      strong_points: [],
      behavior_signals: [],
      avg_score: 6,
    }
    const f = await reconcileFixture({ replies: [resumeReply, copilotReply] })
    const initial = defaultProfile()
    initial.weak_points = [{ point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: '2026-04-01T00:00:00.000Z', times_seen: 1 }]
    await f.repository.save('user-a', initial)

    await f.sessions.create({ sessionId: 'resume-1', userId: 'user-a', mode: 'resume', meta: { target_role: '后端工程师' } })
    await f.sessions.saveReview({ sessionId: 'resume-1', userId: 'user-a', review: '简历复盘文本' })
    await f.sessions.create({ sessionId: 'copilot-1', userId: 'user-a', mode: 'copilot', meta: { recording_mode: 'dual', position: '后端工程师' } })
    await f.sessions.saveReview({ sessionId: 'copilot-1', userId: 'user-a', review: 'Copilot 复盘文本' })

    const queued: TaskRecord[] = []
    const tasks: InterviewDependencies['tasks'] = {
      async enqueue(input) {
        const task: TaskRecord = { task_id: input.taskId, user_id: input.userId, type: input.type, payload: input.payload, status: 'pending', result: null, error: null, attempts: 0, created_at: '', updated_at: '' }
        queued.push(task)
        return task
      },
      async get() { return undefined },
    }
    const interview = new InterviewService({
      sessions: f.sessions, tasks,
      ai: { async complete() { throw new Error('Must not regenerate') }, async *stream() {} },
      profile: f.service,
      states: unavailable as InterviewDependencies['states'],
      ids: { next: () => 'unused' },
      resume: unavailable as InterviewDependencies['resume'],
      knowledge: unavailable as InterviewDependencies['knowledge'],
      knowledgeStore: unavailable as InterviewDependencies['knowledgeStore'],
      settings: unavailable as InterviewDependencies['settings'],
    })
    const recording = new RecordingService({
      sessions: f.sessions, tasks,
      ai: { async complete() { throw new Error('Must not regenerate') }, async *stream() {} },
      profile: f.service,
      ids: { next: () => 'unused' },
      transcription: { async transcribe() { throw new Error('Must not transcribe') } },
    })

    f.setUpdateFailure('throw')
    await interview.runReviewTask({ task_id: 'resume-1', user_id: 'user-a', type: 'resume_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 1, created_at: '', updated_at: '' })
    await recording.runAnalysisTask({ task_id: 'copilot-1', user_id: 'user-a', type: 'copilot_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 1, created_at: '', updated_at: '' })

    const savedResume = await f.sessions.get('resume-1', 'user-a')
    expect(savedResume?.overall).toMatchObject({ avg_score: 7.4, dimension_scores: resumeReply.dimension_scores })
    expect(savedResume?.meta.profile_extract_failed).toBeTrue()
    expect((await f.sessions.get('copilot-1', 'user-a'))?.meta.profile_extract_failed).toBeTrue()

    // Retry via Copilot HTTP route (dispatches copilot_review -> RecordingService).
    f.setUpdateFailure('none')
    const app = boundaryApp({ interview, profile: f.service })
    const res = await app.request('/api/interview/review/copilot-1/generate', { method: 'POST', headers: jsonHeaders })
    expect(res.status).toBe(200)
    expect(queued[0]).toMatchObject({ task_id: 'copilot-1', type: 'copilot_review', payload: { profile_only: true } })
    await recording.runAnalysisTask(queued[0]!)

    const merged = await f.repository.load('user-a')
    expect(merged.weak_points).toHaveLength(1)
    expect(merged.weak_points[0]).toMatchObject({ point: 'GIL 机制', times_seen: 3 })
    expect((await f.sessions.get('copilot-1', 'user-a'))?.meta.profile_extract_failed).toBeFalse()
    expect((await f.sessions.get('resume-1', 'user-a'))?.meta.profile_extract_failed).toBeFalse()
  })

  test('S-8b: preserves markers and keeps retry flag when reconciliation embedding fails again, while decoupling projection', async () => {
    const reply = {
      session_summary: '复盘摘要',
      weak_points: [{ point: '全局解释器锁原理', topic: 'python', score: 4 }],
      strong_points: [],
      behavior_signals: [],
      avg_score: 4,
    }
    const f = await reconcileFixture({ replies: [reply] })
    const initial = defaultProfile()
    initial.weak_points = [{ point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: '2026-04-01T00:00:00.000Z', times_seen: 1 }]
    await f.repository.save('user-a', initial)

    f.setUpdateFailure('throw')
    f.setMemoryWriteFailure('throw')
    const s = makeSession({ session_id: 's-8b', created_at: '2026-04-02T10:00:00.000Z' })
    await f.sessions.create({ sessionId: s.session_id, userId: s.user_id, mode: s.mode })
    await expect(f.service.afterReview({ userId: 'user-a', session: s })).rejects.toThrow()

    // Retry while reconcile fails (partial) but memory-write succeeds.
    f.setReconcileFailure('partial')
    f.setMemoryWriteFailure('none')
    const retry1 = await f.service.afterReview({ userId: 'user-a', session: s })
    expect(retry1.needsRetry).toBeTrue()
    const mid = await f.repository.load('user-a')
    expect(mid._pending_memory).toBeUndefined()
    expect(await f.vectors.listProfileMemories({ userId: 'user-a' })).toHaveLength(2)
    expect(mid.weak_points).toHaveLength(2)
    expect(mid.weak_points[1]?.needs_reconcile).toEqual(['s-8b'])

    // Next retry with healthy embeddings finishes reconciliation cleanly.
    f.setReconcileFailure('none')
    const retry2 = await f.service.afterReview({ userId: 'user-a', session: s })
    expect(retry2.needsRetry).toBeFalse()
    const done = await f.repository.load('user-a')
    expect(done.weak_points).toHaveLength(1)
    expect(done.weak_points[0]?.needs_reconcile).toBeUndefined()
    expect(done.stats.total_sessions).toBe(1)
    expect(f.llmCalls()).toBe(1)
  })

  test('S-8c: retrying B clears A when its projection and review metrics are saved', async () => {
    for (const [modeA, aHasPendingMemory] of [['topic_drill', false], ['topic_drill', true], ['resume', false]] as const) {
      const metrics = { avg_score: 4, dimension_scores: { technical_depth: 0, project_articulation: 6, communication: 7, problem_solving: 3 } }
      const f = await reconcileFixture({
        replies: [
          { session_summary: '会话 A', weak_points: [{ point: '全局解释器锁', topic: 'python', score: 4 }], strong_points: [], behavior_signals: [], ...metrics },
          { session_summary: '会话 B', weak_points: [{ point: 'Python 解释器锁机制', topic: 'python', score: 3 }], strong_points: [], behavior_signals: [], avg_score: 3 },
        ],
      })
      const initial = defaultProfile()
      initial.weak_points = [{ point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: '2026-04-01T00:00:00.000Z', times_seen: 1 }]
      await f.repository.save('user-a', initial)

      for (const sid of ['session-A', 'session-B']) {
        const mode = sid === 'session-A' ? modeA : 'topic_drill'
        await f.sessions.create({ sessionId: sid, userId: 'user-a', mode, topic: 'python' })
        await f.sessions.saveReview({ sessionId: sid, userId: 'user-a', review: `review-${sid}`, overall: mode === 'resume' ? metrics : undefined })
        await f.sessions.updateMeta(sid, 'user-a', { profile_extract_failed: true })
      }

      f.setUpdateFailure('throw')
      f.setMemoryWriteFailure(aHasPendingMemory ? 'storage' : 'none')
      const sessionA = makeSession({ session_id: 'session-A', mode: modeA, created_at: '2026-04-02T10:00:00.000Z' })
      if (aHasPendingMemory) await expect(f.service.afterReview({ userId: 'user-a', session: sessionA })).rejects.toThrow()
      else expect((await f.service.afterReview({ userId: 'user-a', session: sessionA })).needsRetry).toBeTrue()

      f.setMemoryWriteFailure('none')
      const sessionB = makeSession({ session_id: 'session-B', created_at: '2026-04-03T10:00:00.000Z' })
      expect((await f.service.afterReview({ userId: 'user-a', session: sessionB })).needsRetry).toBeTrue()

      // Only retry B.
      f.setUpdateFailure('none')
      const resultB = await f.service.afterReview({ userId: 'user-a', session: sessionB })
      expect(resultB.needsRetry).toBeFalse()
      await f.sessions.updateMeta('session-B', 'user-a', { profile_extract_failed: resultB.needsRetry })

      const afterB = await f.repository.load('user-a')
      expect(afterB.weak_points).toHaveLength(1)
      expect(afterB.weak_points[0]).toMatchObject({ point: 'GIL 机制', times_seen: 3 })
      expect(afterB.weak_points[0]?.needs_reconcile).toBeUndefined()
      expect((await f.sessions.get('session-B', 'user-a'))?.meta.profile_extract_failed).toBeFalse()
      expect((await f.sessions.get('session-A', 'user-a'))?.meta.profile_extract_failed).toBe(aHasPendingMemory)

      if (aHasPendingMemory) {
        expect(afterB._pending_memory?.['session-A']).toBeDefined()
        const resultA = await f.service.afterReview({ userId: 'user-a', session: sessionA })
        expect(resultA.needsRetry).toBeFalse()
        await f.sessions.updateMeta('session-A', 'user-a', { profile_extract_failed: resultA.needsRetry })
        expect((await f.repository.load('user-a'))._pending_memory).toBeUndefined()
        expect((await f.repository.load('user-a')).weak_points[0]?.times_seen).toBe(3)
        expect((await f.sessions.get('session-A', 'user-a'))?.meta.profile_extract_failed).toBeFalse()
      }
      expect(f.llmCalls()).toBe(2)
    }
  })

  test('recovers cleanly when profile merge commits but clearing another session metadata fails transiently', async () => {
    const f = await reconcileFixture({
      replies: [
        { session_summary: 'A', weak_points: [{ point: '全局解释器锁', topic: 'python', score: 4 }], strong_points: [], behavior_signals: [], avg_score: 4 },
        { session_summary: 'B', weak_points: [{ point: '解释器锁问题', topic: 'python', score: 4 }], strong_points: [], behavior_signals: [], avg_score: 4 },
      ],
    })
    const initial = defaultProfile()
    initial.weak_points = [{ point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: '2026-04-01T00:00:00.000Z', times_seen: 1 }]
    await f.repository.save('user-a', initial)
    for (const sid of ['session-A', 'session-B']) {
      await f.sessions.create({ sessionId: sid, userId: 'user-a', mode: 'topic_drill', topic: 'python' })
      await f.sessions.saveReview({ sessionId: sid, userId: 'user-a', review: `review-${sid}` })
      await f.sessions.updateMeta(sid, 'user-a', { profile_extract_failed: true })
    }

    f.setUpdateFailure('throw')
    const sessionA = makeSession({ session_id: 'session-A', created_at: '2026-04-02T10:00:00.000Z' })
    const sessionB = makeSession({ session_id: 'session-B', created_at: '2026-04-03T10:00:00.000Z' })
    await f.service.afterReview({ userId: 'user-a', session: sessionA })
    await f.service.afterReview({ userId: 'user-a', session: sessionB })

    // Fail updateMeta for session-A once right after profile commit.
    let failMetaOnce = true
    const originalUpdateMeta = f.sessions.updateMeta.bind(f.sessions)
    f.sessions.updateMeta = async (sessionId, userId, patch) => {
      if (sessionId === 'session-A' && failMetaOnce) {
        failMetaOnce = false
        throw new Error('synthetic sqlite busy')
      }
      return originalUpdateMeta(sessionId, userId, patch)
    }

    f.setUpdateFailure('none')
    const firstRetry = await f.service.afterReview({ userId: 'user-a', session: sessionB })
    expect(firstRetry.needsRetry).toBeTrue()
    const committed = await f.repository.load('user-a')
    expect(committed.weak_points).toHaveLength(1)
    expect(committed.weak_points[0]?.times_seen).toBe(3)
    expect(committed._pending_reconcile_clear).toEqual(expect.arrayContaining(['session-A', 'session-B']))
    expect((await f.sessions.get('session-A', 'user-a'))?.meta.profile_extract_failed).toBeTrue()
    expect((await f.sessions.get('session-B', 'user-a'))?.meta.profile_extract_failed).toBeTrue()

    const publicProfile = await f.service.get({ userId: 'user-a', requestId: 'get', signal: new AbortController().signal })
    expect(publicProfile).not.toHaveProperty('_pending_reconcile_clear')

    // Second retry clears session-A metadata without re-merging or re-extracting.
    const secondRetry = await f.service.afterReview({ userId: 'user-a', session: sessionB })
    expect(secondRetry.needsRetry).toBeFalse()
    await f.sessions.updateMeta('session-B', 'user-a', { profile_extract_failed: false })
    expect((await f.repository.load('user-a'))._pending_reconcile_clear).toBeUndefined()
    expect((await f.repository.load('user-a')).weak_points[0]?.times_seen).toBe(3)
    expect((await f.sessions.get('session-A', 'user-a'))?.meta.profile_extract_failed).toBeFalse()
    expect((await f.sessions.get('session-B', 'user-a'))?.meta.profile_extract_failed).toBeFalse()
    expect(f.llmCalls()).toBe(2)
  })

  test('S-8d: replays two later reviews on a duplicate entry in chronological order onto primary SM-2 progress', async () => {
    const day1 = '2026-04-01T10:00:00.000Z'
    const day2 = '2026-04-02T10:00:00.000Z'
    const day3 = '2026-04-03T10:00:00.000Z'
    const day4 = '2026-04-04T10:00:00.000Z'
    const day5 = '2026-04-05T10:00:00.000Z'
    const mainSr = sm2Update(sm2Update({}, 3, new Date(day1)), 7, new Date(day2))

    const f = await reconcileFixture({
      replies: [
        { session_summary: '失败场次', weak_points: [{ point: '全局解释器锁', topic: 'python', score: 4 }], strong_points: [], behavior_signals: [], avg_score: 4 },
        { session_summary: '后续场次 2（较晚日期先到）', weak_points: [], strong_points: [], behavior_signals: [], avg_score: 8 },
        { session_summary: '后续场次 1（较早日期后到）', weak_points: [], strong_points: [], behavior_signals: [], avg_score: 7 },
      ],
    })
    const initial = defaultProfile()
    initial.weak_points = [{
      point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: day1, last_seen: day2, times_seen: 1, improved: false,
      sr: mainSr, sr_baseline: {},
      history: [
        { date: day1, event: 'reviewed', session_id: 's1', score: 3, evidence: 'GIL', sm2: true, negative_evidence: true },
        { date: day2, event: 'reviewed', session_id: 's2', score: 7, evidence: 'GIL (7/10)', sm2: true },
      ],
    }]
    await f.repository.save('user-a', initial)

    // Day 3 fails embedding and creates duplicate '全局解释器锁'.
    f.setUpdateFailure('throw')
    const failedSession = makeSession({
      session_id: 's3-fail', created_at: day3,
      questions: [{ id: 1, question: '全局解释器锁' }], scores: [{ question_id: 1, score: 4 }], overall: { avg_score: 4 },
    })
    expect((await f.service.afterReview({ userId: 'user-a', session: failedSession })).needsRetry).toBeTrue()

    // Embedding recovers; Day 5 (score 8) and Day 4 (score 7) both hit the duplicate by exact text before retry.
    f.setUpdateFailure('none')
    await f.service.afterReview({
      userId: 'user-a',
      session: makeSession({ session_id: 's5-later', created_at: day5, questions: [{ id: 1, question: '全局解释器锁' }], scores: [{ question_id: 1, score: 8 }], overall: { avg_score: 8 } }),
    })
    await f.service.afterReview({
      userId: 'user-a',
      session: makeSession({ session_id: 's4-earlier', created_at: day4, questions: [{ id: 1, question: '全局解释器锁' }], scores: [{ question_id: 1, score: 7 }], overall: { avg_score: 7 } }),
    })
    expect((await f.repository.load('user-a')).weak_points).toHaveLength(2)

    // Retry failedSession -> replays Day 3 (4), Day 4 (7), Day 5 (8) in actual chronological order onto mainSr!
    const retry = await f.service.afterReview({ userId: 'user-a', session: failedSession })
    expect(retry.needsRetry).toBeFalse()

    const expectedSr = [
      [day3, 4],
      [day4, 7],
      [day5, 8],
    ].reduce((state, [date, score]) => sm2Update(state, score as number, new Date(date as string)), mainSr)

    const finalProfile = await f.repository.load('user-a')
    expect(finalProfile.weak_points).toHaveLength(1)
    expect(finalProfile.weak_points[0]).toMatchObject({
      point: 'GIL 机制',
      topic: 'python',
      first_seen: day1,
      times_seen: 2,
      improved: true,
      improved_at: day5,
      sr: expectedSr,
      sr_baseline: {},
    })
    expect(finalProfile.weak_points[0]?.needs_reconcile).toBeUndefined()
  })

  test('S-8e: confirms an older prediction onto an explicitly extracted observation with observed metadata and prediction history', async () => {
    const oldDate = '2026-01-01T00:00:00.000Z'
    const obsDate = '2026-04-05T10:00:00.000Z'
    const f = await reconcileFixture({
      replies: [{ session_summary: '观察到 GIL 薄弱', weak_points: [{ point: '全局解释器锁原理', topic: 'python', score: 3 }], strong_points: [], behavior_signals: [], avg_score: 3 }],
    })
    const initial = defaultProfile()
    initial.weak_points = [{
      point: 'GIL 机制', topic: '后端岗', source: 'predicted', first_seen: oldDate, last_seen: '2026-04-01T00:00:00.000Z',
      times_seen: 4, improved: true, improved_at: '2026-02-01T00:00:00.000Z',
      sr: { repetitions: 5, interval_days: 30, ease_factor: 2.5, last_score: 9, next_review: '2026-05-01' },
      history: [{ date: oldDate, event: 'predicted_prep', evidence: 'JD 要求' }],
    }]
    await f.repository.save('user-a', initial)

    f.setUpdateFailure('throw')
    const failedSession = makeSession({
      session_id: 's-8e', created_at: obsDate, topic: 'python',
      questions: [{ id: 1, question: '全局解释器锁原理' }], scores: [{ question_id: 1, score: 3 }], overall: { avg_score: 3 },
    })
    expect((await f.service.afterReview({ userId: 'user-a', session: failedSession })).needsRetry).toBeTrue()
    expect((await f.repository.load('user-a')).weak_points).toHaveLength(2)

    f.setUpdateFailure('none')
    expect((await f.service.afterReview({ userId: 'user-a', session: failedSession })).needsRetry).toBeFalse()

    const merged = await f.repository.load('user-a')
    expect(merged.weak_points).toHaveLength(1)
    const confirmed = merged.weak_points[0]!
    expect(confirmed).toMatchObject({
      point: '全局解释器锁原理',
      source: 'observed',
      topic: 'python',
      times_seen: 1,
      first_seen: obsDate,
      improved: false,
      sr: sm2Update({}, 3, new Date(obsDate)),
      sr_baseline: {},
    })
    expect(confirmed.needs_reconcile).toBeUndefined()
    expect(confirmed.history).toContainEqual({ date: oldDate, event: 'predicted_prep', evidence: 'JD 要求', prediction_only: true })
    expect(confirmed.history).toContainEqual(expect.objectContaining({ event: 'prediction_confirmed', role: '后端岗', prediction: 'GIL 机制' }))

    // Importing an older backup that still has the unconfirmed prediction absorbs it cleanly.
    const backup = defaultProfile()
    backup.weak_points = [structuredClone(initial.weak_points[0]!)]
    const imported = mergeProfiles(merged, backup)
    expect(imported.weak_points).toHaveLength(1)
    expect(imported.weak_points[0]).toMatchObject({ source: 'observed', topic: 'python', times_seen: 1 })
  })

  test('pins extractions awaiting reconciliation beyond the 100-entry cache limit even after projection clears', async () => {
    const f = await reconcileFixture({
      replies: [
        { session_summary: '失败场次', weak_points: [{ point: '全局解释器锁', topic: 'python', score: 4 }], strong_points: [], behavior_signals: [], avg_score: 4 },
        { session_summary: '新场次', weak_points: [], strong_points: [], behavior_signals: [], avg_score: 8 },
      ],
    })
    const initial = defaultProfile()
    initial.weak_points = [{ point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: '2026-04-01T00:00:00.000Z', times_seen: 1 }]
    await f.repository.save('user-a', initial)

    f.setUpdateFailure('throw')
    const failedSession = makeSession({ session_id: 'pinned-reconcile', created_at: '2026-04-02T10:00:00.000Z' })
    expect((await f.service.afterReview({ userId: 'user-a', session: failedSession })).needsRetry).toBeTrue()
    expect((await f.repository.load('user-a'))._pending_memory).toBeUndefined()

    // Add 110 completed extractions and trigger trimming with a new session.
    await f.repository.update('user-a', profile => {
      const cache = profile.session_extractions as Record<string, unknown>
      for (let i = 0; i < 110; i += 1) cache[`completed-${i}`] = { session_summary: 'done' }
    })
    f.setUpdateFailure('none')
    await f.service.afterReview({ userId: 'user-a', session: makeSession({ session_id: 'trigger-trim', questions: [], scores: [] }) })

    const beforeRetry = await f.repository.load('user-a')
    expect((beforeRetry.session_extractions as Record<string, unknown>)['pinned-reconcile']).toBeDefined()
    expect(Object.keys(beforeRetry.session_extractions as object).length).toBeLessThanOrEqual(101)

    // Retrying hits cache (does NOT re-extract or increment total_sessions) and moves it to recent tail.
    expect((await f.service.afterReview({ userId: 'user-a', session: failedSession })).needsRetry).toBeFalse()
    const afterRetry = await f.repository.load('user-a')
    expect(afterRetry.weak_points).toHaveLength(1)
    expect(afterRetry.stats.total_sessions).toBe(2)
    expect((afterRetry.session_extractions as Record<string, unknown>)['pinned-reconcile']).toBeDefined()
    expect(f.llmCalls()).toBe(2)
  })

  test('concurrent retries and snapshot drift during reconciliation merge exactly once without losing concurrent writes', async () => {
    const f = await reconcileFixture({
      replies: [
        { session_summary: 'A', weak_points: [{ point: '全局解释器锁', topic: 'python', score: 4 }], strong_points: [], behavior_signals: [], avg_score: 4 },
        { session_summary: 'B', weak_points: [{ point: '解释器锁机制', topic: 'python', score: 4 }], strong_points: [], behavior_signals: [], avg_score: 4 },
      ],
    })
    const initial = defaultProfile()
    initial.weak_points = [{ point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: '2026-04-01T00:00:00.000Z', times_seen: 1 }]
    await f.repository.save('user-a', initial)
    for (const sid of ['conc-A', 'conc-B']) {
      await f.sessions.create({ sessionId: sid, userId: 'user-a', mode: 'topic_drill', topic: 'python' })
      await f.sessions.saveReview({ sessionId: sid, userId: 'user-a', review: sid })
      await f.sessions.updateMeta(sid, 'user-a', { profile_extract_failed: true })
    }

    f.setUpdateFailure('throw')
    const sA = makeSession({ session_id: 'conc-A', created_at: '2026-04-02T10:00:00.000Z' })
    const sB = makeSession({ session_id: 'conc-B', created_at: '2026-04-03T10:00:00.000Z' })
    await f.service.afterReview({ userId: 'user-a', session: sA })
    await f.service.afterReview({ userId: 'user-a', session: sB })

    // Inject a concurrent write while the first reconcile call is computing embeddings outside the lock.
    let drifted = false
    const originalEmbed = f.deps.embeddings.embed.bind(f.deps.embeddings)
    f.deps.embeddings.embed = async (context, texts) => {
      if (context.requestId.includes('profile-reconcile') && !drifted) {
        drifted = true
        await f.repository.update('user-a', profile => {
          profile.weak_points.push({ point: 'Python GIL 竞争', topic: 'python', source: 'observed', first_seen: '2026-04-04T10:00:00.000Z', times_seen: 1, needs_reconcile: ['conc-C'], sr: {}, sr_baseline: {}, history: [] })
        })
      }
      return originalEmbed(context, texts)
    }

    f.setUpdateFailure('none')
    const [resA, resB] = await Promise.all([
      f.service.afterReview({ userId: 'user-a', session: sA }),
      f.service.afterReview({ userId: 'user-a', session: sB }),
    ])
    expect(resA.needsRetry).toBeFalse()
    expect(resB.needsRetry).toBeFalse()

    const stored = await f.repository.load('user-a')
    expect(stored.weak_points).toHaveLength(1)
    expect(stored.weak_points[0]).toMatchObject({ point: 'GIL 机制', times_seen: 4 })
    expect(stored.weak_points[0]?.needs_reconcile).toBeUndefined()
    expect(f.llmCalls()).toBe(2)
  })

  test('cancellation during profile-reconcile preserves needs_reconcile markers untouched', async () => {
    const f = await reconcileFixture({
      replies: [{ session_summary: '失败', weak_points: [{ point: '全局解释器锁', topic: 'python', score: 4 }], strong_points: [], behavior_signals: [], avg_score: 4 }],
    })
    const initial = defaultProfile()
    initial.weak_points = [{ point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: '2026-04-01T00:00:00.000Z', times_seen: 1 }]
    await f.repository.save('user-a', initial)

    f.setUpdateFailure('throw')
    const s = makeSession({ session_id: 'cancel-reconcile', created_at: '2026-04-02T10:00:00.000Z' })
    await f.service.afterReview({ userId: 'user-a', session: s })
    const before = await f.repository.load('user-a')

    const controller = new AbortController()
    const entered = gate(); const release = gate()
    const originalEmbed = f.deps.embeddings.embed.bind(f.deps.embeddings)
    f.deps.embeddings.embed = async (context, texts) => {
      if (context.requestId.includes('profile-reconcile')) {
        entered.resolve()
        await release.promise
      }
      return originalEmbed(context, texts)
    }
    const pending = f.service.afterReview({ userId: 'user-a', session: s, context: { requestId: 'task', userId: 'user-a', signal: controller.signal } })
      .then(() => undefined, error => error)
    await entered.promise
    controller.abort(new Error('lease lost'))
    release.resolve()
    expect(await pending).toMatchObject({ message: 'lease lost' })
    expect(await f.repository.load('user-a')).toEqual(before)
  })

  test('recovers cleanly when reconciliation succeeds but updateMeta fails transiently on current session even after 100+ new sessions', async () => {
    const f = await reconcileFixture({
      replies: [
        { session_summary: '摘要', weak_points: [{ point: '全局解释器锁', topic: 'python', score: 4 }], strong_points: [], behavior_signals: [], avg_score: 4 },
        { session_summary: '后续会话', weak_points: [], strong_points: [], behavior_signals: [], avg_score: 8 },
      ],
    })
    const initial = defaultProfile()
    initial.weak_points = [{ point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: '2026-04-01T00:00:00.000Z', times_seen: 1 }]
    await f.repository.save('user-a', initial)
    await f.sessions.create({ sessionId: 'meta-fail', userId: 'user-a', mode: 'topic_drill', topic: 'python' })
    await f.sessions.saveReview({ sessionId: 'meta-fail', userId: 'user-a', review: '复盘' })

    const tasks: InterviewDependencies['tasks'] = {
      async enqueue(input) { return { task_id: input.taskId, user_id: input.userId, type: input.type, payload: input.payload, status: 'pending', result: null, error: null, attempts: 0, created_at: '', updated_at: '' } },
      async get() { return undefined },
    }
    let failClearOnce = false
    const originalUpdateMeta = f.sessions.updateMeta.bind(f.sessions)
    f.sessions.updateMeta = async (sessionId, userId, patch) => {
      if (failClearOnce && patch.profile_extract_failed === false) {
        failClearOnce = false
        throw new Error('synthetic caller updateMeta failure')
      }
      return originalUpdateMeta(sessionId, userId, patch)
    }
    const interview = new InterviewService({
      sessions: f.sessions, tasks,
      ai: { async complete() { throw new Error('Must not regenerate') }, async *stream() {} },
      profile: f.service,
      states: unavailable as InterviewDependencies['states'],
      ids: { next: () => 'unused' },
      resume: unavailable as InterviewDependencies['resume'],
      knowledge: unavailable as InterviewDependencies['knowledge'],
      knowledgeStore: unavailable as InterviewDependencies['knowledgeStore'],
      settings: unavailable as InterviewDependencies['settings'],
    })

    f.setUpdateFailure('throw')
    await interview.runReviewTask({ task_id: 'meta-fail', user_id: 'user-a', type: 'drill_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 1, created_at: '', updated_at: '' })
    expect((await f.sessions.get('meta-fail', 'user-a'))?.meta.profile_extract_failed).toBeTrue()

    // First retry commits profile merge, then fails clearing session metadata.
    f.setUpdateFailure('none')
    failClearOnce = true
    await interview.runReviewTask({ task_id: 'meta-fail', user_id: 'user-a', type: 'drill_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 2, created_at: '', updated_at: '' })
    const afterMetaFail = await f.repository.load('user-a')
    expect(afterMetaFail.weak_points).toHaveLength(1)
    expect(afterMetaFail.weak_points[0]?.times_seen).toBe(2)
    expect(afterMetaFail._pending_reconcile_clear).toEqual(['meta-fail'])
    expect((await f.sessions.get('meta-fail', 'user-a'))?.meta.profile_extract_failed).toBeTrue()

    // Over 100 completed sessions run and trigger cache trimming; meta-fail must stay pinned!
    await f.repository.update('user-a', profile => {
      const cache = profile.session_extractions as Record<string, unknown>
      for (let i = 0; i < 110; i += 1) cache[`later-${i}`] = { session_summary: 'done' }
    })
    await f.service.afterReview({ userId: 'user-a', session: makeSession({ session_id: 'trigger-trim-after-meta-fail', questions: [], scores: [] }) })
    expect(((await f.repository.load('user-a')).session_extractions as Record<string, unknown>)['meta-fail']).toBeDefined()

    // Second retry clears session metadata from cache with zero re-extraction or double-counting.
    await interview.runReviewTask({ task_id: 'meta-fail', user_id: 'user-a', type: 'drill_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 3, created_at: '', updated_at: '' })
    const finalProfile = await f.repository.load('user-a')
    expect(finalProfile.weak_points).toHaveLength(1)
    expect(finalProfile.weak_points[0]?.times_seen).toBe(2)
    expect(finalProfile.stats.total_sessions).toBe(2)
    expect(finalProfile._pending_reconcile_clear).toBeUndefined()
    expect((await f.sessions.get('meta-fail', 'user-a'))?.meta.profile_extract_failed).toBeFalse()
    expect(f.llmCalls()).toBe(2)
  })

  test('keeps current session extraction pinned past 100+ sessions when updateMeta fails right after reconcile and memory projection both complete', async () => {
    const f = await reconcileFixture({
      replies: [
        { session_summary: '双向失败场次', weak_points: [{ point: '全局解释器锁', topic: 'python', score: 4 }], strong_points: [], behavior_signals: [], avg_score: 4 },
        { session_summary: '后续场次', weak_points: [], strong_points: [], behavior_signals: [], avg_score: 8 },
      ],
    })
    const initial = defaultProfile()
    initial.weak_points = [{ point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: '2026-04-01T00:00:00.000Z', times_seen: 1 }]
    await f.repository.save('user-a', initial)
    await f.sessions.create({ sessionId: 'both-fail', userId: 'user-a', mode: 'topic_drill', topic: 'python' })
    await f.sessions.saveReview({ sessionId: 'both-fail', userId: 'user-a', review: '复盘' })
    await f.sessions.updateMeta('both-fail', 'user-a', { profile_extract_failed: true })

    f.setUpdateFailure('throw')
    f.setMemoryWriteFailure('storage')
    const bothSession = makeSession({ session_id: 'both-fail', created_at: '2026-04-02T10:00:00.000Z' })
    await expect(f.service.afterReview({ userId: 'user-a', session: bothSession })).rejects.toThrow()

    // Both reconcile and memory-write succeed, but updateMeta(false) throws once.
    f.setUpdateFailure('none')
    f.setMemoryWriteFailure('none')
    let failOnce = true
    const originalUpdateMeta = f.sessions.updateMeta.bind(f.sessions)
    f.sessions.updateMeta = async (sessionId, userId, patch) => {
      if (failOnce && sessionId === 'both-fail' && patch.profile_extract_failed === false) {
        failOnce = false
        throw new Error('synthetic post-projection updateMeta failure')
      }
      return originalUpdateMeta(sessionId, userId, patch)
    }

    const retry1 = await f.service.afterReview({ userId: 'user-a', session: bothSession })
    expect(retry1.needsRetry).toBeTrue()
    const mid = await f.repository.load('user-a')
    expect(mid.weak_points).toHaveLength(1)
    expect(mid._pending_memory).toBeUndefined()
    expect(mid._pending_reconcile_clear).toEqual(['both-fail'])

    await f.repository.update('user-a', profile => {
      const cache = profile.session_extractions as Record<string, unknown>
      for (let i = 0; i < 110; i += 1) cache[`done-${i}`] = { session_summary: 'done' }
    })
    await f.service.afterReview({ userId: 'user-a', session: makeSession({ session_id: 'trim-both', questions: [], scores: [] }) })
    expect(((await f.repository.load('user-a')).session_extractions as Record<string, unknown>)['both-fail']).toBeDefined()

    const retry2 = await f.service.afterReview({ userId: 'user-a', session: bothSession })
    expect(retry2.needsRetry).toBeFalse()
    const after = await f.repository.load('user-a')
    expect(after.stats.total_sessions).toBe(2)
    expect(after.weak_points[0]?.times_seen).toBe(2)
    expect(after._pending_reconcile_clear).toBeUndefined()
    expect((await f.sessions.get('both-fail', 'user-a'))?.meta.profile_extract_failed).toBeFalse()
    expect(f.llmCalls()).toBe(2)
  })

  test('writes current session clear state at most once and stays pinned past 100+ sessions when resume saveReview or recording updateMeta fails after reconcile', async () => {
    // 1. Resume mode: saveReview failure right after reconcile must NOT unpin current session.
    {
      const resumeReply = {
        session_summary: '简历面试复盘',
        weak_points: [{ point: '全局解释器锁', topic: 'python', score: 4 }],
        strong_points: [],
        behavior_signals: [],
        avg_score: 7.2,
        dimension_scores: { technical_depth: 7, project_articulation: 7, communication: 8, problem_solving: 7 },
      }
      const f = await reconcileFixture({
        replies: [
          resumeReply,
          { session_summary: '后续会话', weak_points: [], strong_points: [], behavior_signals: [], avg_score: 8 },
        ],
      })
      const initial = defaultProfile()
      initial.weak_points = [{ point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: '2026-04-01T00:00:00.000Z', times_seen: 1 }]
      await f.repository.save('user-a', initial)
      await f.sessions.create({ sessionId: 'resume-meta-fail', userId: 'user-a', mode: 'resume', meta: { target_role: '后端工程师' } })
      await f.sessions.saveReview({ sessionId: 'resume-meta-fail', userId: 'user-a', review: '简历复盘正文', overall: { avg_score: resumeReply.avg_score } })

      const tasks: InterviewDependencies['tasks'] = {
        async enqueue(input) { return { task_id: input.taskId, user_id: input.userId, type: input.type, payload: input.payload, status: 'pending', result: null, error: null, attempts: 0, created_at: '', updated_at: '' } },
        async get() { return undefined },
      }
      let clearCalls = 0
      let failSaveReviewOnce = false
      const originalUpdateMeta = f.sessions.updateMeta.bind(f.sessions)
      const originalSaveReview = f.sessions.saveReview.bind(f.sessions)
      f.sessions.updateMeta = async (sessionId, userId, patch) => {
        if (sessionId === 'resume-meta-fail' && patch.profile_extract_failed === false) clearCalls += 1
        return originalUpdateMeta(sessionId, userId, patch)
      }
      f.sessions.saveReview = async (input) => {
        if (failSaveReviewOnce && input.sessionId === 'resume-meta-fail') {
          failSaveReviewOnce = false
          throw new Error('synthetic resume saveReview failure')
        }
        return originalSaveReview(input)
      }
      const interview = new InterviewService({
        sessions: f.sessions, tasks,
        ai: { async complete() { throw new Error('Must not regenerate') }, async *stream() {} },
        profile: f.service,
        states: unavailable as InterviewDependencies['states'],
        ids: { next: () => 'unused' },
        resume: unavailable as InterviewDependencies['resume'],
        knowledge: unavailable as InterviewDependencies['knowledge'],
        knowledgeStore: unavailable as InterviewDependencies['knowledgeStore'],
        settings: unavailable as InterviewDependencies['settings'],
      })

      f.setUpdateFailure('throw')
      failSaveReviewOnce = true
      await interview.runReviewTask({ task_id: 'resume-meta-fail', user_id: 'user-a', type: 'resume_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 1, created_at: '', updated_at: '' })
      expect((await f.sessions.get('resume-meta-fail', 'user-a'))?.meta.profile_extract_failed).toBeTrue()

      // Retry reconciles cleanly, then fails in caller's saveReview before updateMeta(false).
      f.setUpdateFailure('none')
      failSaveReviewOnce = true
      await interview.runReviewTask({ task_id: 'resume-meta-fail', user_id: 'user-a', type: 'resume_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 2, created_at: '', updated_at: '' })
      expect(clearCalls).toBe(0)
      const afterFail = await f.repository.load('user-a')
      expect(afterFail.weak_points).toHaveLength(1)
      expect(afterFail.weak_points[0]?.times_seen).toBe(2)
      expect(afterFail._pending_reconcile_clear).toEqual(['resume-meta-fail'])
      expect((await f.sessions.get('resume-meta-fail', 'user-a'))?.meta.profile_extract_failed).toBeTrue()

      // A different session can retry its projection while the resume still needs its own score write.
      await f.sessions.create({ sessionId: 'trim-resume', userId: 'user-a', mode: 'topic_drill' })
      await f.sessions.saveReview({ sessionId: 'trim-resume', userId: 'user-a', review: '专项复盘' })
      const otherTask: TaskRecord = { task_id: 'trim-resume', user_id: 'user-a', type: 'drill_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 1, created_at: '', updated_at: '' }
      f.setMemoryWriteFailure('storage')
      await interview.runReviewTask(otherTask)
      expect((await f.sessions.get('trim-resume', 'user-a'))?.meta.profile_extract_failed).toBeTrue()

      // Retrying the other session projects its memory and trims the completed cache.
      await f.repository.update('user-a', profile => {
        const cache = profile.session_extractions as Record<string, unknown>
        for (let i = 0; i < 110; i += 1) cache[`resume-later-${i}`] = { session_summary: 'done' }
      })
      f.setMemoryWriteFailure('none')
      await interview.runReviewTask({ ...otherTask, attempts: 2 })
      expect((await f.sessions.get('trim-resume', 'user-a'))?.meta.profile_extract_failed).toBeFalse()
      expect((await f.sessions.get('resume-meta-fail', 'user-a'))?.meta.profile_extract_failed).toBeTrue()
      expect((await f.sessions.get('resume-meta-fail', 'user-a'))?.overall.dimension_scores).toBeUndefined()
      expect(((await f.repository.load('user-a')).session_extractions as Record<string, unknown>)['resume-meta-fail']).toBeDefined()
      const retryContext = { requestId: 'retry-resume', userId: 'user-a', signal: new AbortController().signal }
      expect(await interview.generateReview(retryContext, 'resume-meta-fail')).toMatchObject({ status: 'pending' })

      // Final retry persists metrics, calls updateMeta(false) ONCE, and clears pin without re-extracting.
      await interview.runReviewTask({ task_id: 'resume-meta-fail', user_id: 'user-a', type: 'resume_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 3, created_at: '', updated_at: '' })
      expect(clearCalls).toBe(1)
      const done = await f.repository.load('user-a')
      expect(done.weak_points).toHaveLength(1)
      expect(done.weak_points[0]?.times_seen).toBe(2)
      expect(done.stats.total_sessions).toBe(2)
      expect(done._pending_reconcile_clear).toBeUndefined()
      const savedSession = await f.sessions.get('resume-meta-fail', 'user-a')
      expect(savedSession?.meta.profile_extract_failed).toBeFalse()
      expect(savedSession?.overall).toMatchObject({ avg_score: 7.2, dimension_scores: resumeReply.dimension_scores })
      expect(f.llmCalls()).toBe(2)
    }

    // 2. RecordingService (copilot/recording): single updateMeta(false) write; failure keeps session pinned past 100+ sessions.
    {
      const f = await reconcileFixture({
        replies: [
          { session_summary: '录音复盘', weak_points: [{ point: '全局解释器锁', topic: 'python', score: 4 }], strong_points: [], behavior_signals: [], avg_score: 4 },
          { session_summary: '后续会话', weak_points: [], strong_points: [], behavior_signals: [], avg_score: 8 },
        ],
      })
      const initial = defaultProfile()
      initial.weak_points = [{ point: 'GIL 机制', topic: 'python', source: 'observed', first_seen: '2026-04-01T00:00:00.000Z', times_seen: 1 }]
      await f.repository.save('user-a', initial)
      await f.sessions.create({ sessionId: 'rec-meta-fail', userId: 'user-a', mode: 'recording' })
      await f.sessions.saveReview({ sessionId: 'rec-meta-fail', userId: 'user-a', review: '录音复盘正文' })

      const tasks: InterviewDependencies['tasks'] = {
        async enqueue(input) { return { task_id: input.taskId, user_id: input.userId, type: input.type, payload: input.payload, status: 'pending', result: null, error: null, attempts: 0, created_at: '', updated_at: '' } },
        async get() { return undefined },
      }
      let clearAttempts = 0
      let failClearOnce = false
      const originalUpdateMeta = f.sessions.updateMeta.bind(f.sessions)
      f.sessions.updateMeta = async (sessionId, userId, patch) => {
        if (sessionId === 'rec-meta-fail' && patch.profile_extract_failed === false) {
          clearAttempts += 1
          if (failClearOnce) {
            failClearOnce = false
            throw new Error('synthetic recording updateMeta failure')
          }
        }
        return originalUpdateMeta(sessionId, userId, patch)
      }
      const recording = new RecordingService({
        sessions: f.sessions, tasks,
        ai: { async complete() { throw new Error('Must not regenerate') }, async *stream() {} },
        profile: f.service,
        ids: { next: () => 'unused' },
        transcription: { async transcribe() { throw new Error('Must not transcribe') } },
      })

      f.setUpdateFailure('throw')
      await recording.runAnalysisTask({ task_id: 'rec-meta-fail', user_id: 'user-a', type: 'recording_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 1, created_at: '', updated_at: '' })
      expect((await f.sessions.get('rec-meta-fail', 'user-a'))?.meta.profile_extract_failed).toBeTrue()

      f.setUpdateFailure('none')
      failClearOnce = true
      await recording.runAnalysisTask({ task_id: 'rec-meta-fail', user_id: 'user-a', type: 'recording_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 2, created_at: '', updated_at: '' })
      expect(clearAttempts).toBe(1)
      expect((await f.repository.load('user-a'))._pending_reconcile_clear).toEqual(['rec-meta-fail'])
      expect((await f.sessions.get('rec-meta-fail', 'user-a'))?.meta.profile_extract_failed).toBeTrue()

      await f.repository.update('user-a', profile => {
        const cache = profile.session_extractions as Record<string, unknown>
        for (let i = 0; i < 110; i += 1) cache[`rec-later-${i}`] = { session_summary: 'done' }
      })
      await f.service.afterReview({ userId: 'user-a', session: makeSession({ session_id: 'trim-rec', questions: [], scores: [] }) })
      expect(((await f.repository.load('user-a')).session_extractions as Record<string, unknown>)['rec-meta-fail']).toBeDefined()

      await recording.runAnalysisTask({ task_id: 'rec-meta-fail', user_id: 'user-a', type: 'recording_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 3, created_at: '', updated_at: '' })
      expect(clearAttempts).toBe(2)
      const done = await f.repository.load('user-a')
      expect(done.weak_points).toHaveLength(1)
      expect(done.weak_points[0]?.times_seen).toBe(2)
      expect(done.stats.total_sessions).toBe(2)
      expect(done._pending_reconcile_clear).toBeUndefined()
      expect((await f.sessions.get('rec-meta-fail', 'user-a'))?.meta.profile_extract_failed).toBeFalse()
      expect(f.llmCalls()).toBe(2)
    }

    // 3. Fresh review (no needs_reconcile) where caller's updateMeta(false) fails right after memory projection.
    {
      const f = await reconcileFixture({
        replies: [
          { session_summary: '正常提取', weak_points: [{ point: '缓存雪崩', topic: 'cache', score: 4 }], strong_points: [], behavior_signals: [], avg_score: 4 },
          { session_summary: '后续会话', weak_points: [], strong_points: [], behavior_signals: [], avg_score: 8 },
        ],
      })
      await f.sessions.create({ sessionId: 'fresh-meta-fail', userId: 'user-a', mode: 'topic_drill', topic: 'cache' })
      await f.sessions.saveReview({ sessionId: 'fresh-meta-fail', userId: 'user-a', review: '复盘' })
      const tasks: InterviewDependencies['tasks'] = {
        async enqueue(input) { return { task_id: input.taskId, user_id: input.userId, type: input.type, payload: input.payload, status: 'pending', result: null, error: null, attempts: 0, created_at: '', updated_at: '' } },
        async get() { return undefined },
      }
      let failClearOnce = true
      const originalUpdateMeta = f.sessions.updateMeta.bind(f.sessions)
      f.sessions.updateMeta = async (sessionId, userId, patch) => {
        if (failClearOnce && sessionId === 'fresh-meta-fail' && patch.profile_extract_failed === false) {
          failClearOnce = false
          throw new Error('synthetic fresh updateMeta failure')
        }
        return originalUpdateMeta(sessionId, userId, patch)
      }
      const interview = new InterviewService({
        sessions: f.sessions, tasks,
        ai: { async complete() { throw new Error('Must not regenerate') }, async *stream() {} },
        profile: f.service,
        states: unavailable as InterviewDependencies['states'],
        ids: { next: () => 'unused' },
        resume: unavailable as InterviewDependencies['resume'],
        knowledge: unavailable as InterviewDependencies['knowledge'],
        knowledgeStore: unavailable as InterviewDependencies['knowledgeStore'],
        settings: unavailable as InterviewDependencies['settings'],
      })

      await interview.runReviewTask({ task_id: 'fresh-meta-fail', user_id: 'user-a', type: 'drill_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 1, created_at: '', updated_at: '' })
      expect((await f.sessions.get('fresh-meta-fail', 'user-a'))?.meta.profile_extract_failed).toBeTrue()
      expect((await f.repository.load('user-a'))._pending_reconcile_clear).toEqual(['fresh-meta-fail'])

      await f.repository.update('user-a', profile => {
        const cache = profile.session_extractions as Record<string, unknown>
        for (let i = 0; i < 110; i += 1) cache[`fresh-later-${i}`] = { session_summary: 'done' }
      })
      await f.service.afterReview({ userId: 'user-a', session: makeSession({ session_id: 'trim-fresh', questions: [], scores: [] }) })
      expect(((await f.repository.load('user-a')).session_extractions as Record<string, unknown>)['fresh-meta-fail']).toBeDefined()

      await interview.runReviewTask({ task_id: 'fresh-meta-fail', user_id: 'user-a', type: 'drill_review', payload: { profile_only: true }, status: 'running', result: null, error: null, attempts: 2, created_at: '', updated_at: '' })
      const done = await f.repository.load('user-a')
      expect(done.stats.total_sessions).toBe(2)
      expect(done.weak_points[0]?.times_seen).toBe(1)
      expect(done._pending_reconcile_clear).toBeUndefined()
      expect((await f.sessions.get('fresh-meta-fail', 'user-a'))?.meta.profile_extract_failed).toBeFalse()
      expect(f.llmCalls()).toBe(2)
    }
  })
})
