import type { InterviewStreamEvent } from './results.ts'
import { assertContextActive, type RequestContext } from '../kernel/context.ts'
import { AppError, AuthenticationError, ProviderResponseError } from '../kernel/errors.ts'
import { parseJsonResponse } from '../kernel/json.ts'
import { finiteNumber, identifier, objectArray, record, requiredText, stringArray, textValue, StructuredOutputError, uniqueIds } from '../kernel/structured-output.ts'
import { STRUCTURED_CHAT_OPTIONS } from '../provider/ports.ts'
import { predictionRole } from '../profile/predicted-weak-points.ts'
import type { InterviewUseCases, InterviewDependencies } from './ports.ts'
import type { InterviewDraftResult, InterviewResumeResult, InterviewReviewSubmissionResult, InterviewStartResult, JobPrepPreview, JobPrepStartResult, TaskStatusResult } from './results.ts'
import type {
  InterviewAnswer,
  InterviewMode,
  InterviewQuestion,
  InterviewSession,
  JobPrepInput,
  StartInterviewInput,
  TaskRecord,
} from './model.ts'
import {
  DRILL_EVALUATION_PROMPT,
  DRILL_QUESTION_PROMPT,
  fill,
  JOB_EVALUATION_PROMPT,
  JOB_PREVIEW_PROMPT,
  JOB_QUESTION_PROMPT,
  REFERENCE_ANSWER_PROMPT,
  REVIEW_PROMPT,
} from './prompts.ts'
import { ResumeInterviewEngine } from './resume-state-machine.ts'
import { resumeOverall, validateOverall, validateScoreDetails } from './structured-review.ts'

function object(value: unknown): Record<string, unknown> { return record(value) }

function questions(value: unknown, limit: number): InterviewQuestion[] {
  const items = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && !Array.isArray(value) && Array.isArray((value as Record<string, unknown>).questions)
      ? (value as { questions: unknown[] }).questions
      : undefined
  if (!items) throw new StructuredOutputError('expected a question array', 'questions')
  if (items.length > limit) throw new StructuredOutputError(`must contain at most ${limit} questions`, 'questions')
  const output = items.map((item, index) => {
    const source = record(item, `questions[${index}]`)
    const question = requiredText(source.question, `questions[${index}].question`)
    const difficulty = source.difficulty === undefined ? 3 : finiteNumber(source.difficulty, `questions[${index}].difficulty`, 1, 5)
    const id = source.id === undefined ? index + 1 : identifier(source.id, `questions[${index}].id`)
    for (const field of ['focus_area', 'category', 'intent']) if (source[field] !== undefined) textValue(source[field], `questions[${index}].${field}`)
    return { ...source, id, question, difficulty } as InterviewQuestion
  })
  uniqueIds(output.map((item) => item.id), 'questions')
  return output
}

function topicQuestionMaxTokens(count: number): number {
  return Math.min(8192, Math.max(2048, count * 512))
}

function answerMap(answers: InterviewAnswer[]): Map<string, string> {
  return new Map(answers.map((answer) => [String(answer.question_id), String(answer.answer || '')]))
}

function answerOverride(value: unknown): InterviewAnswer[] | undefined {
  if (!Array.isArray(value)) return undefined
  const output: InterviewAnswer[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined
    const source = item as Record<string, unknown>
    if ((typeof source.question_id !== 'string' && typeof source.question_id !== 'number') || typeof source.answer !== 'string') return undefined
    output.push({ ...source, question_id: source.question_id, answer: source.answer } as InterviewAnswer)
  }
  return output
}

function answersFromTranscript(session: InterviewSession): InterviewAnswer[] {
  const output: InterviewAnswer[] = []
  const remaining = new Map<string, InterviewQuestion[]>()
  for (const question of session.questions) {
    const matches = remaining.get(question.question) || []
    matches.push(question)
    remaining.set(question.question, matches)
  }
  let activeQuestion: InterviewQuestion | undefined
  for (const message of session.transcript) {
    if (message.role === 'assistant') {
      activeQuestion = remaining.get(message.content)?.shift()
      continue
    }
    if (activeQuestion) output.push({ question_id: activeQuestion.id, answer: message.content })
    activeQuestion = undefined
  }
  return output
}

function reviewResult(value: unknown, session: InterviewSession): { scores: Array<Record<string, unknown>>; overall: Record<string, unknown> } {
  const source = record(value)
  if (!Array.isArray(source.scores)) throw new StructuredOutputError('expected an array', 'scores')
  const ids = new Set(session.questions.map((question) => String(question.id)))
  const scores = source.scores.map((item, index) => {
    const score = record(item, `scores[${index}]`)
    const questionId = score.question_id
    if ((typeof questionId !== 'string' && typeof questionId !== 'number') || !ids.has(String(questionId))) throw new StructuredOutputError('unknown question_id', `scores[${index}].question_id`)
    finiteNumber(score.score, `scores[${index}].score`, 0, 10)
    validateScoreDetails(score, `scores[${index}]`)
    return score
  })
  uniqueIds(scores.map((score) => score.question_id as string | number), 'scores.question_id')
  const overall = validateOverall(source.overall)
  return { scores, overall }
}

function qaText(items: InterviewQuestion[], answers: InterviewAnswer[]): string {
  const values = answerMap(answers)
  return items.map((question) => {
    const answer = values.get(String(question.id)) || ''
    return `### Q${question.id} | 难度 ${question.difficulty || 3}/5\n**考察点**: ${question.focus_area || ''}\n**题目**: ${question.question}\n**回答**: ${answer || '未作答'}`
  }).join('\n\n')
}

function markdownReview(title: string, session: InterviewSession, result: Record<string, unknown>): string {
  const scores = Array.isArray(result.scores) ? result.scores as Array<Record<string, unknown>> : []
  const overall = objectOrEmpty(result.overall)
  const byId = new Map(scores.map((score) => [String(score.question_id), score]))
  const lines = [`# ${title}`, '', '## 整体表现', String(overall.summary || '暂无总结')]
  if (typeof overall.avg_score === 'number') lines.push('', `平均分：${overall.avg_score}/10`)
  lines.push('', '## 逐题反馈')
  for (const question of session.questions) {
    const score = byId.get(String(question.id)) || {}
    lines.push('', `### Q${question.id} ${question.question}`, `- 得分：${score.score ?? '-'}/10`, `- 点评：${score.assessment || '暂无'}`, `- 改进：${score.improvement || '暂无'}`)
  }
  const weak = Array.isArray(overall.new_weak_points) ? overall.new_weak_points : []
  if (weak.length) lines.push('', '## 需要提升', ...weak.map((item) => `- ${typeof item === 'string' ? item : JSON.stringify(item)}`))
  return lines.join('\n')
}

function objectOrEmpty(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

// Older sessions only stored display labels, which may have come from the model.
function originalJobFields(meta: InterviewSession['meta']) {
  const input = objectOrEmpty(meta.jd_input)
  return {
    company: typeof input.company === 'string' ? input.company.trim() : '',
    position: typeof input.position === 'string' ? input.position.trim() : '',
  }
}

function jobPreview(value: unknown, input: JobPrepInput, resumeUsed: boolean): JobPrepPreview {
  const source = record(value)
  const alignment = record(source.resume_alignment, 'resume_alignment')
  const modelCompany = textValue(source.company, 'company')
  const modelPosition = textValue(source.position, 'position')
  if (typeof alignment.resume_used !== 'boolean') throw new StructuredOutputError('expected a boolean', 'resume_alignment.resume_used')
  return {
    company: input.company?.trim() || modelCompany,
    position: input.position?.trim() || modelPosition,
    role_summary: requiredText(source.role_summary, 'role_summary'),
    focus_areas: objectArray(source.focus_areas, 'focus_areas').map((item, i) => ({
      area: requiredText(item.area, `focus_areas[${i}].area`), priority: requiredText(item.priority, `focus_areas[${i}].priority`), reason: requiredText(item.reason, `focus_areas[${i}].reason`),
    })),
    likely_question_groups: objectArray(source.likely_question_groups, 'likely_question_groups').map((item, i) => ({
      title: requiredText(item.title, `likely_question_groups[${i}].title`), reason: requiredText(item.reason, `likely_question_groups[${i}].reason`), sample_questions: stringArray(item.sample_questions, `likely_question_groups[${i}].sample_questions`),
    })),
    resume_alignment: {
      resume_used: resumeUsed,
      fit_assessment: requiredText(alignment.fit_assessment, 'resume_alignment.fit_assessment'),
      matching_evidence: stringArray(alignment.matching_evidence, 'resume_alignment.matching_evidence'),
      risk_gaps: stringArray(alignment.risk_gaps, 'resume_alignment.risk_gaps'),
      recommended_stories: objectArray(alignment.recommended_stories, 'resume_alignment.recommended_stories').map((item, i) => ({
        project: requiredText(item.project, `resume_alignment.recommended_stories[${i}].project`), reason: requiredText(item.reason, `resume_alignment.recommended_stories[${i}].reason`),
      })),
    },
    prep_priorities: stringArray(source.prep_priorities, 'prep_priorities'),
    question_blueprint: objectArray(source.question_blueprint, 'question_blueprint').map((item, i) => ({
      category: requiredText(item.category, `question_blueprint[${i}].category`),
      focus_area: requiredText(item.focus_area, `question_blueprint[${i}].focus_area`),
      intent: requiredText(item.intent, `question_blueprint[${i}].intent`),
      difficulty: finiteNumber(item.difficulty, `question_blueprint[${i}].difficulty`, 1, 5),
    })),
    jd_excerpt: input.jd_text.trim().slice(0, 1500),
  }
}

function userId(context: RequestContext): string {
  if (!context.userId) throw new AuthenticationError()
  return context.userId
}

export class InterviewService implements InterviewUseCases {
  private readonly resumeEngine: ResumeInterviewEngine

  constructor(private readonly deps: InterviewDependencies) {
    this.resumeEngine = new ResumeInterviewEngine(deps.ai, deps.states, deps.profile, deps.maxQuestionsPerPhase)
  }

  private async generateJobPreview(context: RequestContext, input: JobPrepInput): Promise<JobPrepPreview> {
    const id = userId(context)
    const jd = input.jd_text.trim()
    if (jd.length < 50) throw new AppError('JD 内容太短，无法分析。', 400)
    const useResume = input.use_resume ?? true
    const resumeContext = useResume ? (await this.deps.resume.text(context)).slice(0, 5000) : ''
    const parsed = object(parseJsonResponse(await this.deps.ai.complete(context, [
      { role: 'system', content: '你是 JD 备面分析引擎。只返回 JSON。' },
      { role: 'user', content: fill(JOB_PREVIEW_PROMPT, {
        company: input.company || '未提供', position: input.position || '未提供', jd_text: jd.slice(0, 6000),
        resume_context: resumeContext || '未启用简历联动',
        user_profile: await this.deps.profile.summary(id, undefined, undefined, { includePredictions: false }),
      }) },
    ], STRUCTURED_CHAT_OPTIONS)))
    return jobPreview(parsed, input, Boolean(useResume && resumeContext))
  }

  // The operation and its session are committed together. A lost HTTP response
  // can be retried without another model call, including after a server restart.
  private async jobOperation(context: RequestContext, key: string, input: unknown, generate: (context: RequestContext) => Promise<{ sessionId: string; meta: Record<string, unknown>; questions: InterviewQuestion[]; existing: boolean }>): Promise<InterviewSession> {
    const id = userId(context)
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(input)))
    const fingerprint = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('')
    const owner = crypto.randomUUID()
    const operation = await this.deps.sessions.claimJobPrep({ userId: id, key, fingerprint, owner })
    if (operation.state === 'conflict') throw new AppError('本次请求的岗位资料已改变，请重新分析。', 409, 'job_prep_input_conflict')
    if (operation.state === 'busy') throw new AppError('正在生成，请稍后重试或在历史记录中查看。', 409)
    if (operation.state === 'done') {
      const session = await this.deps.sessions.get(operation.sessionId!, id)
      if (!session) throw new AppError('备面记录已删除，请重新分析。', 404)
      return session
    }
    const heartbeat = setInterval(() => void this.deps.sessions.renewJobPrep(id, key, owner).catch(() => undefined), 30_000)
    try {
      // Closing a browser must not cancel an already accepted generation.
      const result = await generate({ ...context, signal: AbortSignal.timeout(600_000) })
      if (!await this.deps.sessions.completeJobPrep({ ...result, userId: id, key, owner })) {
        throw new AppError('备面记录已变更或删除，请刷新历史记录。', 409)
      }
      const session = await this.deps.sessions.get(result.sessionId, id)
      if (!session) throw new AppError('备面记录已删除，请重新分析。', 404)
      return session
    } catch (error) {
      await this.deps.sessions.releaseJobPrep(id, key, owner)
      throw error
    } finally {
      clearInterval(heartbeat)
    }
  }

  private jobMeta(input: JobPrepInput, preview: Record<string, unknown>) {
    const company = input.company?.trim() || ''
    const position = input.position?.trim() || ''
    return {
      jd_input: { company, position },
      preview_without_predictions: !input.preview_data,
      company: company || String(preview.company || '').trim(),
      position: position || String(preview.position || '').trim() || 'JD 备面',
      jd_text: input.jd_text.trim(), use_resume: input.use_resume ?? true, preview,
    }
  }

  async previewJob(context: RequestContext, input: JobPrepInput): Promise<{ session_id: string; preview: JobPrepPreview }> {
    userId(context)
    if (input.jd_text.trim().length < 50) throw new AppError('JD 内容太短，无法分析。', 400)
    const normalized = { jd_text: input.jd_text.trim(), company: input.company?.trim() || '', position: input.position?.trim() || '', use_resume: input.use_resume ?? true }
    const session = await this.jobOperation(context, `preview:${input.request_id || crypto.randomUUID()}`, normalized, async (generationContext) => {
      const preview = await this.generateJobPreview(generationContext, normalized)
      return { sessionId: this.deps.ids.next(), meta: this.jobMeta(normalized, preview), questions: [], existing: false }
    })
    return { session_id: session.session_id, preview: session.meta.preview as JobPrepPreview }
  }

  async startJob(context: RequestContext, input: JobPrepInput): Promise<JobPrepStartResult> {
    const id = userId(context)
    if (!input.session_id && !input.request_id) throw new AppError('直接开始训练需要 request_id，请刷新页面后重试。', 400)
    const saved = input.session_id ? await this.deps.sessions.get(input.session_id, id) : undefined
    if (input.session_id && (!saved || saved.mode !== 'jd_prep')) throw new AppError('备面记录不存在。', 404)
    if (saved && saved.status !== 'prepared' && !saved.questions.length) throw new AppError('该记录不能开始训练。', 409)
    const fromSession = (session: InterviewSession): JobPrepStartResult => {
      const stored = session.meta
      const meta = { company: String(stored.company || ''), position: String(stored.position || 'JD 备面'), jd_text: String(stored.jd_text || ''), use_resume: stored.use_resume !== false, preview: object(stored.preview) }
      return { session_id: session.session_id, mode: 'jd_prep', questions: session.questions, preview: meta.preview, company: meta.company, position: meta.position, meta }
    }
    if (saved?.questions.length) return fromSession(saved)
    // A saved plan is authoritative: client fields cannot rewrite it on start.
    const effective: JobPrepInput = saved ? {
      ...originalJobFields(saved.meta), jd_text: String(saved.meta.jd_text || ''),
      use_resume: saved.meta.use_resume !== false, preview_data: objectOrEmpty(saved.meta.preview),
    } : input
    const jd = effective.jd_text.trim()
    if (jd.length < 50) throw new AppError('JD 内容太短，无法生成训练。', 400)
    const key = saved ? `start:${saved.session_id}` : `start-request:${input.request_id}`
    const session = await this.jobOperation(context, key, saved ? { session_id: saved.session_id } : effective, async (generationContext) => {
      const preview = effective.preview_data || await this.generateJobPreview(generationContext, effective)
      // Legacy and client-supplied previews may embed predictions anywhere in free text.
      // Keep them for display, but only reuse a known prediction-free analysis for generation.
      const usePreview = saved ? saved.meta.preview_without_predictions === true : !effective.preview_data
      const analysis = usePreview ? preview : { company: effective.company, position: effective.position }
      const role = predictionRole(effective.position) || (usePreview ? predictionRole(preview.position) : '')
      const resumeContext = (effective.use_resume ?? true) ? (await this.deps.resume.text(generationContext)).slice(0, 5000) : ''
      const generated = questions(parseJsonResponse(await this.deps.ai.complete(generationContext, [
        { role: 'system', content: '你是 JD 备面出题引擎。只返回 JSON 对象，题目放在 questions 数组中。' },
        { role: 'user', content: fill(JOB_QUESTION_PROMPT, {
          preview: JSON.stringify(analysis, null, 2).slice(0, 5000), jd_text: jd.slice(0, 5000),
          resume_context: resumeContext || '未启用简历联动',
          user_profile: await this.deps.profile.summary(id, undefined, undefined, role ? { predictionRole: role } : { includePredictions: false }),
        }) },
      ], STRUCTURED_CHAT_OPTIONS)), 8)
      if (generated.length < 4) throw new AppError('JD 备面出题失败，生成的问题数量不足。请重试。', 500)
      return { sessionId: saved?.session_id || this.deps.ids.next(), meta: saved?.meta ?? this.jobMeta(effective, preview), questions: generated, existing: Boolean(saved) }
    })
    return fromSession(session)
  }

  async start(context: RequestContext, input: StartInterviewInput): Promise<InterviewStartResult> {
    const id = userId(context)
    const sessionId = this.deps.ids.next()
    if (input.mode === 'topic_drill') {
      const topics = await this.deps.knowledgeStore.loadTopics(id)
      if (!input.topic || !topics[input.topic]) throw new AppError(`Invalid topic. Available: ${JSON.stringify(Object.keys(topics))}`, 400)
      const training = await this.deps.settings.loadTraining(id)
      const count = input.num_questions || training.num_questions
      const divergence = input.divergence || training.divergence
      const [knowledge, highFrequency] = await Promise.all([
        this.deps.knowledge.context(context, input.topic, [`${topics[input.topic]!.name} 核心知识点 面试常见问题`], { charBudget: 8000 }),
        this.deps.knowledgeStore.readHighFrequency(id, input.topic),
      ])
      // Build retrieval intent from information available before generating questions.
      const memoryQuery = [
        `专项训练：${topics[input.topic]!.name}`,
        knowledge.trim() ? `本轮知识点：${knowledge.slice(0, 1000)}` : '',
        highFrequency.trim() ? `高频考点：${highFrequency.slice(0, 400)}` : '',
      ].filter(Boolean).join('\n')
      let generated: InterviewQuestion[] = []
      for (let attempt = 0; attempt < 2 && generated.length !== count; attempt += 1) {
        await assertContextActive(context)
        // Sessions may disappear during generation. Read recent questions after the async history lookup too.
        const profile = await this.deps.profile.summary(id, input.topic, memoryQuery, { context })
        const recent = await this.deps.sessions.recentQuestions(id, input.topic)
        await assertContextActive(context)
        const text = await this.deps.ai.complete(context, [
          { role: 'system', content: '你是专项训练出题引擎。只返回 JSON 对象，题目放在 questions 数组中。' },
          { role: 'user', content: fill(DRILL_QUESTION_PROMPT, { topic_name: topics[input.topic]!.name, num_questions: count, knowledge_context: knowledge, user_profile: profile, high_frequency: highFrequency.slice(0, 4000) || '暂无', recent_questions: recent.map((value) => `- ${value}`).join('\n') || '暂无', divergence }) },
        ], { ...STRUCTURED_CHAT_OPTIONS, maxTokens: topicQuestionMaxTokens(count) })
        try { generated = questions(parseJsonResponse(text), count) } catch { generated = [] }
      }
      if (generated.length !== count) throw new ProviderResponseError('模型返回的专项训练题目不完整，已自动重试，请稍后再试或更换模型。')
      await this.deps.sessions.create({ sessionId, userId: id, mode: 'topic_drill', topic: input.topic, questions: generated })
      return { session_id: sessionId, mode: 'topic_drill', topic: input.topic, questions: generated }
    }
    if (input.mode === 'resume') {
      const targetRole = (input.target_role || await this.deps.profile.targetRole(id)).trim()
      if (!targetRole) throw new AppError('请先填写目标岗位', 400)
      await this.deps.profile.updateTargetRole(id, targetRole)
      const started = await this.resumeEngine.start(context, { sessionId, targetRole, jobDescription: (input.job_description || '').trim(), resumeContext: await this.deps.resume.text(context) })
      await this.deps.sessions.create({ sessionId, userId: id, mode: 'resume', topic: input.topic, meta: { target_role: targetRole, job_description: (input.job_description || '').trim() } })
      try {
        await this.deps.states.save(sessionId, id, started.state)
        await this.deps.sessions.appendMessage(sessionId, id, 'assistant', started.opening)
      } catch (error) {
        await this.deps.sessions.delete(sessionId, id)
        throw error
      }
      return { session_id: sessionId, mode: 'resume', topic: input.topic, target_role: targetRole, job_description: (input.job_description || '').trim(), message: started.opening }
    }
    throw new AppError(`Unsupported mode for this endpoint: ${input.mode}`, 400)
  }

  async chat(context: RequestContext, sessionId: string, message: string) {
    const id = userId(context)
    const state = await this.deps.states.load(sessionId, id)
    if (!state) throw new AppError('Session not found or no recoverable state.', 404)
    if (state.is_finished) return { session_id: sessionId, message: '', is_finished: true }
    await this.deps.sessions.appendMessage(sessionId, id, 'user', message)
    const reply = await this.resumeEngine.turn(context, sessionId, state, message)
    if (reply.message) await this.deps.sessions.appendMessage(sessionId, id, 'assistant', reply.message)
    return { session_id: sessionId, message: reply.message, is_finished: reply.isFinished }
  }

  async *chatStream(context: RequestContext, sessionId: string, message: string): AsyncIterable<InterviewStreamEvent> {
    const id = userId(context)
    const state = await this.deps.states.load(sessionId, id)
    if (!state) throw new AppError('Session not found or no recoverable state.', 404)
    if (state.is_finished) { yield { done: true, is_finished: true }; return }
    await this.deps.sessions.appendMessage(sessionId, id, 'user', message)
    let full = ''
    let completion: Extract<InterviewStreamEvent, { done: true }> | undefined
    for await (const event of this.resumeEngine.stream(context, sessionId, state, message)) {
      if ('token' in event) { full += event.token; yield event }
      else completion = event
    }
    // Completion is observable only after both state and transcript are durable.
    if (full) await this.deps.sessions.appendMessage(sessionId, id, 'assistant', full)
    if (completion) yield completion
  }

  private taskType(mode: InterviewMode): string {
    return ({ resume: 'resume_review', topic_drill: 'drill_review', jd_prep: 'jd_review', recording: 'recording_review', copilot: 'copilot_review' } as const)[mode]
  }

  private async dispatch(session: InterviewSession, answersOverride?: InterviewAnswer[], profileOnly = false): Promise<InterviewReviewSubmissionResult> {
    await this.deps.sessions.updateStatus(session.session_id, session.user_id, 'reviewing', { clearError: true })
    await this.deps.tasks.enqueue({ taskId: session.session_id, userId: session.user_id, type: this.taskType(session.mode), payload: { session_id: session.session_id, ...(answersOverride !== undefined ? { answers_override: answersOverride } : {}), ...(profileOnly ? { profile_only: true } : {}) } })
    return { session_id: session.session_id, mode: session.mode, status: 'pending' }
  }

  async end(context: RequestContext, sessionId: string, answers: InterviewAnswer[]): Promise<InterviewReviewSubmissionResult> {
    const id = userId(context)
    const session = await this.deps.sessions.get(sessionId, id)
    if (!session) throw new AppError('Session not found.', 404)
    if (session.status === 'prepared') throw new AppError('请先开始训练。', 409)
    if (session.status === 'reviewed') return { session_id: sessionId, mode: session.mode, status: 'done' }
    if (session.status === 'reviewing') return { session_id: sessionId, mode: session.mode, status: 'pending' }
    const batchMode = session.mode === 'topic_drill' || session.mode === 'jd_prep'
    if (batchMode) await this.deps.sessions.saveAnswers(sessionId, id, answers)
    if (session.status === 'ongoing') { await this.deps.sessions.updateStatus(sessionId, id, 'ended'); session.status = 'ended' }
    return this.dispatch(session, batchMode ? answers : undefined)
  }

  async draft(context: RequestContext, sessionId: string, answers: InterviewAnswer[]): Promise<InterviewDraftResult> {
    const id = userId(context)
    const session = await this.deps.sessions.get(sessionId, id)
    if (!session) throw new AppError('Session not found.', 404)
    if (session.mode !== 'topic_drill' && session.mode !== 'jd_prep') throw new AppError('Only batch-mode sessions support drafts.', 400)
    if (session.status !== 'ongoing') return { session_id: sessionId, status: session.status, saved: false }
    await this.deps.sessions.saveAnswers(sessionId, id, answers)
    return { session_id: sessionId, status: 'ongoing', saved: true }
  }

  async generateReview(context: RequestContext, sessionId: string): Promise<InterviewReviewSubmissionResult> {
    const id = userId(context)
    const session = await this.deps.sessions.get(sessionId, id)
    if (!session) throw new AppError('Session not found.', 404)
    if (session.status === 'reviewed' && !session.meta.profile_extract_failed) return { session_id: sessionId, mode: session.mode, status: 'done' }
    if (session.status === 'reviewing') return { session_id: sessionId, mode: session.mode, status: 'pending' }
    if (session.status === 'ongoing') throw new AppError('面试尚未结束，请先结束面试再生成复盘。', 400)
    if (!['ended', 'review_failed', 'reviewed'].includes(session.status)) throw new AppError(`当前状态 ${session.status} 不支持重新生成复盘。`, 400)
    return this.dispatch(session, undefined, session.review != null && Boolean(session.meta.profile_extract_failed))
  }

  private async updateProfile(session: InterviewSession, context: RequestContext): Promise<void> {
    if (!this.deps.profile.afterReview) return
    let profileResult: Awaited<ReturnType<NonNullable<InterviewDependencies['profile']['afterReview']>>>
    try {
      profileResult = await this.deps.profile.afterReview({ userId: session.user_id, session, context, deferCurrentClear: true })
      await assertContextActive(context)
      const metrics = session.mode === 'resume' ? resumeOverall(profileResult?.extraction) : {}
      if (Object.keys(metrics).length) await this.deps.sessions.saveReview({ sessionId: session.session_id, userId: session.user_id, review: session.review || '', scores: session.scores, weakPoints: session.weak_points, overall: { ...session.overall, ...metrics } })
      await assertContextActive(context)
      const needsRetry = Boolean(profileResult?.needsRetry)
      await this.deps.sessions.updateMeta(session.session_id, session.user_id, { profile_extract_failed: needsRetry })
      if (!needsRetry && this.deps.profile.setSessionClearPending) {
        try {
          await this.deps.profile.setSessionClearPending({ userId: session.user_id, sessionId: session.session_id, pending: false, context })
        } catch {
          await assertContextActive(context)
        }
      }
    } catch {
      await assertContextActive(context)
      await this.deps.sessions.updateMeta(session.session_id, session.user_id, { profile_extract_failed: true })
      if (profileResult && this.deps.profile.setSessionClearPending) {
        try {
          await this.deps.profile.setSessionClearPending({ userId: session.user_id, sessionId: session.session_id, pending: true, context })
        } catch {
          await assertContextActive(context)
        }
      }
    }
  }

  async runReviewTask(task: TaskRecord): Promise<Record<string, unknown> | undefined> {
    const session = await this.deps.sessions.get(task.task_id, task.user_id)
    if (!session) throw new Error('Session not found.')
    const context: RequestContext = { requestId: `task:${task.task_id}`, userId: task.user_id, signal: task.signal || new AbortController().signal, assertActive: task.assertActive }
    try {
      if (task.payload.profile_only === true) {
        if (session.review == null) throw new Error('No saved review to synchronize')
        await assertContextActive(context)
        await this.deps.sessions.updateStatus(session.session_id, session.user_id, 'reviewed', { clearError: true })
        await this.updateProfile({ ...session, status: 'reviewed' }, context)
        return { session_id: session.session_id, status: 'done' }
      }
      if (session.mode === 'resume') {
        const state = await this.deps.states.load(session.session_id, session.user_id)
        if (!state) throw new Error('会话状态已失效，无法恢复')
        const transcript = state.messages.map((message) => `${message.role === 'user' ? '**候选人**' : '**面试官**'}: ${message.content}`).join('\n\n')
        const evaluations = state.eval_history.map((evaluation) => `- [${evaluation.phase || ''}] ${evaluation.score ?? '?'}/10 — ${evaluation.brief || ''}${evaluation.evidence ? `（原话：${evaluation.evidence}）` : ''}`).join('\n')
        const review = await this.deps.ai.complete(context, [{ role: 'system', content: fill(REVIEW_PROMPT, { mode: session.mode, topic: session.topic || '', transcript, evaluations, resume_context: state.resume_context }) }, { role: 'user', content: '请生成复盘报告。' }])
        await assertContextActive(context)
        await this.deps.sessions.saveReview({ sessionId: session.session_id, userId: session.user_id, review })
      } else if (session.mode === 'topic_drill' || session.mode === 'jd_prep') {
        const answers = answerOverride(task.payload.answers_override) ?? answersFromTranscript(session)
        let parsed: Record<string, unknown>
        if (session.mode === 'topic_drill') {
          const topics = await this.deps.knowledgeStore.loadTopics(session.user_id)
          const topicName = topics[session.topic || '']?.name || session.topic || ''
          const references = await this.deps.knowledge.context(context, session.topic || '', session.questions.map((question) => question.question), { topK: 2, charBudget: 8000 })
          parsed = object(parseJsonResponse(await this.deps.ai.complete(context, [{ role: 'system', content: '你是训练评估引擎。只返回 JSON。' }, { role: 'user', content: fill(DRILL_EVALUATION_PROMPT, { topic_name: topicName, qa_pairs: qaText(session.questions, answers), references }) }], STRUCTURED_CHAT_OPTIONS)))
        } else {
          const jd = typeof session.meta.jd_text === 'string' ? session.meta.jd_text.trim() : ''
          const { company, position } = originalJobFields(session.meta)
          const requirements = jd
            ? `公司：${company || '未提供'}\n岗位：${position || '未提供'}\n原始 JD：\n${jd.slice(0, 6000)}`
            : '未保存原始 JD，请按回答的准确性、完整性和表达清晰度等通用标准评分，不推测招聘要求。'
          parsed = object(parseJsonResponse(await this.deps.ai.complete(context, [
            { role: 'system', content: '你是 JD 备面评估引擎。只返回 JSON。' },
            { role: 'user', content: fill(JOB_EVALUATION_PROMPT, { requirements, qa_pairs: qaText(session.questions, answers) }) },
          ], STRUCTURED_CHAT_OPTIONS)))
        }
        const { scores, overall } = reviewResult(parsed, session)
        const difficulty = new Map(session.questions.map((question) => [String(question.id), question.difficulty || 3]))
        for (const score of scores) if (score.difficulty === undefined) score.difficulty = difficulty.get(String(score.question_id)) || 3
        await assertContextActive(context)
        await this.deps.sessions.saveReview({ sessionId: session.session_id, userId: session.user_id, review: markdownReview(session.mode === 'topic_drill' ? '专项训练复盘' : 'JD 定向备面复盘', session, parsed), scores, weakPoints: Array.isArray(overall.new_weak_points) ? overall.new_weak_points : [], overall })
      } else {
        throw new Error(`Unsupported review mode: ${session.mode}`)
      }
      const reviewed = await this.deps.sessions.get(session.session_id, session.user_id)
      await assertContextActive(context)
      if (reviewed) await this.updateProfile(reviewed, context)
      return { session_id: session.session_id, status: 'done' }
    } catch (error) {
      await assertContextActive(context)
      await this.deps.sessions.updateStatus(session.session_id, session.user_id, 'review_failed', { reviewError: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500) })
      throw error
    }
  }

  async referenceAnswer(context: RequestContext, sessionId: string, questionId: string | number) {
    const id = userId(context)
    const session = await this.deps.sessions.get(sessionId, id)
    if (!session) throw new AppError('Session not found.', 404)
    const key = String(questionId)
    if (session.reference_answers[key]) return { reference_answer: session.reference_answers[key], cached: true }
    const question = session.questions.find((item) => String(item.id) === key)
    if (!question) throw new AppError('Question not found in session.', 404)
    if (!session.topic) throw new AppError('Session missing topic or question text.', 400)
    const topics = await this.deps.knowledgeStore.loadTopics(id)
    const references = await this.deps.knowledge.context(context, session.topic, [question.question], { topK: 3, charBudget: 5000 })
    const answer = (await this.deps.ai.complete(context, [{ role: 'user', content: fill(REFERENCE_ANSWER_PROMPT, { topic_name: topics[session.topic]?.name || session.topic, question: question.question, knowledge_context: references || '（暂无参考材料）' }) }])).trim()
    await this.deps.sessions.saveReferenceAnswer(sessionId, id, key, answer)
    return { reference_answer: answer, cached: false }
  }

  async resume(context: RequestContext, sessionId: string): Promise<InterviewResumeResult> {
    const id = userId(context)
    await this.deps.sessions.expireStaleReviewing(id)
    const session = await this.deps.sessions.get(sessionId, id)
    if (!session) throw new AppError('Session not found.', 404)
    const state = session.mode === 'resume' ? await this.deps.states.load(sessionId, id) : undefined
    return { session_id: sessionId, mode: session.mode, topic: session.topic, status: session.status, review_error: session.review_error, transcript: session.transcript, questions: session.questions, target_role: String(session.meta.target_role || ''), job_description: String(session.meta.job_description || ''), meta: session.meta, can_continue: Boolean(state && !state.is_finished), is_finished: Boolean(state?.is_finished), has_review: Boolean(session.review) }
  }

  async review(context: RequestContext, sessionId: string): Promise<InterviewSession> {
    const session = await this.deps.sessions.get(sessionId, userId(context))
    if (!session) throw new AppError('Session not found.', 404)
    if (!session.review) throw new AppError('Interview not yet reviewed.', 400)
    return session
  }

  async history(context: RequestContext, input: { limit?: number; offset?: number; mode?: InterviewMode; topic?: string }) {
    const id = userId(context)
    await this.deps.sessions.expireStaleReviewing(id)
    return this.deps.sessions.list({ userId: id, limit: Math.min(100, Math.max(1, input.limit ?? 20)), offset: Math.max(0, input.offset ?? 0), mode: input.mode, topic: input.topic })
  }

  async delete(context: RequestContext, sessionId: string) {
    const id = userId(context)
    const deleted = await this.deps.sessions.delete(sessionId, id)
    // A committed deletion already blocks late projections. Retry leftover JSON cleanup
    // even when the session is gone, and surface failures if cleanup is the only operation.
    let cleared: boolean | undefined
    try {
      cleared = await this.deps.profile.discardPendingMemory?.(id, sessionId)
    } catch (error) {
      if (!deleted) throw error
    }
    if (!deleted && !cleared) throw new AppError('Session not found.', 404)
    return { ok: true as const }
  }

  topics(context: RequestContext) { return this.deps.sessions.topics(userId(context)) }

  async task(context: RequestContext, taskId: string): Promise<TaskStatusResult> {
    const id = userId(context)
    const [task, session] = await Promise.all([this.deps.tasks.get(taskId, id), this.deps.sessions.get(taskId, id)])
    if (!task && !session) throw new AppError('Task not found.', 404)
    if (session?.status === 'reviewed') return { status: 'done', type: task?.type || this.taskType(session.mode) }
    if (session?.status === 'review_failed') return { status: 'error', type: task?.type || this.taskType(session.mode), error: session.review_error }
    if (!task) return { status: 'pending', type: session ? this.taskType(session.mode) : 'review' }
    return { status: task.status === 'pending' || task.status === 'running' ? 'pending' : task.status, type: task.type, ...(task.error ? { error: task.error } : {}), ...(task.result || {}) }
  }
}
