import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  AppError,
  AuthService,
  ensureDefaultAccount,
  AiService,
  EmbeddingService,
  KnowledgeIndexService,
  KnowledgeService,
  InterviewService,
  PersistentTaskQueue,
  ProfileService,
  PersonalAgentService,
  DataMigrationService,
  QuotaService,
  ResumeService,
  ShortTranscriptionService,
  LongTranscriptionService,
  RecordingService,
  CopilotPrepService,
  CopilotSessionService,
  CopilotRealtimeService,
  VoiceprintService,
  SettingsService,
  SettingsOperationsService,
  type PlatformProviderConfig,
} from '@techspar/core'
import { BunCopilotRepository, BunDataMigrationRepository, BunInterviewSessionRepository, BunKnowledgeVectorRepository, BunPersonalAgentRepository, BunResumeInterviewStateRepository, BunTaskRepository, BunUsageRepository, BunUserRepository } from '@techspar/db'
import {
  BcryptPasswordHasher,
  FileProviderSettingsRepository,
  FileKnowledgeStore,
  FileResumeStore,
  FileCandidateProfileRepository,
  FilePersonalDocumentStore,
  JoseTokenService,
  loadConfig,
  ShortUuidGenerator,
  PortableDocumentTextExtractor,
  PortablePersonalDocumentExtractor,
  FileMigrationStore,
  EncryptedFileVoiceprintRepository,
  TarGzipArchiveCodec,
} from '@techspar/platform'
import { DashScopeLongAsrDriver, QwenStreamingAsrFactory, DashScopeShortAsrDriver, OpenAiChatDriverFactory, OpenAiEmbeddingDriverFactory, TavilyWebSearchDriver, TencentVoiceprintDriverFactory } from '@techspar/providers'
import { createBunWebSocket, type BunWebSocketData } from 'hono/bun'
import { createApp } from './app.ts'
import type { ExtensionContext, Extensions } from './extensions.ts'
import { withLongRequestTimeout } from './server-options.ts'
import { createRegistrationRateLimit, RegistrationRateLimit } from './http/registration-rate-limit.ts'

export type BootstrapOptions = {
  extensions?: Extensions
  env?: Record<string, string | undefined>
  startTasks?: boolean
}

export async function createBunRuntime(options: BootstrapOptions = {}) {
  const env = options.env ?? process.env
  const extensions = options.extensions ?? {}
  const config = loadConfig(env)
  const platform: PlatformProviderConfig = {
    llm: { api_base: config.platformLlmApiBase, api_key: config.platformLlmApiKey, model: config.platformLlmModel },
    embedding: {
      api_base: config.platformEmbeddingApiBase,
      api_key: config.platformEmbeddingApiKey,
      api_model: config.platformEmbeddingModel,
    },
    dailyCallLimit: config.platformDailyCallLimit,
    tokenLimit: config.platformTokenLimit,
    tokenWindow: config.platformTokenWindow,
  }

  mkdirSync(dirname(config.dbPath), { recursive: true })
  const users = new BunUserRepository(config.dbPath, config.defaultEmail)
  users.initialize()
  const tokens = new JoseTokenService(config.jwtSecret, Date.now, users)
  const extensionContext: ExtensionContext = { dbPath: config.dbPath, tokens, env, platform }
  extensions.assertConfig?.(extensionContext)

  const registrationRateLimit = createRegistrationRateLimit(
    new RegistrationRateLimit(join(dirname(config.dbPath), 'registration-limits.db')),
    env.REGISTRATION_TRUST_LOOPBACK_PROXY === 'true',
  )
  const passwordHasher = new BcryptPasswordHasher()
  const ids = new ShortUuidGenerator()
  await ensureDefaultAccount(users, passwordHasher, ids, {
    email: config.defaultEmail,
    password: config.defaultPassword,
    name: config.defaultName,
    ...(env.TECHSPAR_DESKTOP_MODE === '1' ? { rotateLegacyPassword: 'admin123' } : {}),
  })
  const usageRepository = new BunUsageRepository(config.dbPath)
  usageRepository.initialize()

  const baseSettingsRepository = new FileProviderSettingsRepository(config.dataDir)
  const settingsRepository = extensions.settingsRepository
    ? extensions.settingsRepository(baseSettingsRepository, extensionContext)
    : baseSettingsRepository
  const persistedSystem = await settingsRepository.loadSystem()
  const registration = { allowRegistration: persistedSystem?.allow_registration ?? config.allowRegistration }
  const auth = new AuthService(users, passwordHasher, tokens, ids, registration)

  const baseQuota = new QuotaService(usageRepository, platform)
  const quota = extensions.quota ? extensions.quota(baseQuota, extensionContext) : baseQuota
  const chatDrivers = new OpenAiChatDriverFactory()
  const embeddingDrivers = new OpenAiEmbeddingDriverFactory()
  const ai = new AiService(settingsRepository, platform, quota, chatDrivers)
  const embeddings = new EmbeddingService(settingsRepository, platform, embeddingDrivers)
  const vectorRepository = new BunKnowledgeVectorRepository(config.dbPath)
  vectorRepository.initialize()
  const knowledgeStore = new FileKnowledgeStore(config.dataDir)
  const knowledgeIndex = new KnowledgeIndexService(knowledgeStore, vectorRepository, embeddings)

  const baseSettings = new SettingsService(settingsRepository, users, knowledgeIndex, platform, registration)
  const settings = extensions.settings ? extensions.settings(baseSettings, extensionContext) : baseSettings
  const knowledge = new KnowledgeService({
    store: knowledgeStore,
    extractor: new PortableDocumentTextExtractor(),
    index: knowledgeIndex,
    ai,
    ids: new ShortUuidGenerator(),
  })

  const baseTranscription = {
    recording: new LongTranscriptionService(settingsRepository, new DashScopeLongAsrDriver()),
    short: new ShortTranscriptionService(settingsRepository, new DashScopeShortAsrDriver()),
  }
  const transcription = extensions.transcription
    ? extensions.transcription(baseTranscription, { quota, context: extensionContext })
    : baseTranscription

  const resume = new ResumeService({
    store: new FileResumeStore(config.dataDir),
    extractor: new PortableDocumentTextExtractor(),
    index: { async invalidate(userId) { await vectorRepository.deleteChunks(userId, 'resume_chunk') } },
    ai,
    transcription: transcription.short,
  })
  const sessions = new BunInterviewSessionRepository(config.dbPath)
  sessions.initialize()
  const interviewStates = new BunResumeInterviewStateRepository(config.dbPath)
  interviewStates.initialize()
  const taskRepository = new BunTaskRepository(config.dbPath)
  taskRepository.initialize()
  const taskQueue = new PersistentTaskQueue(taskRepository)
  const profileRepository = new FileCandidateProfileRepository(config.dataDir)
  const profile = new ProfileService({ repository: profileRepository, sessions, tasks: taskQueue, ai, embeddings, vectors: vectorRepository, resume, knowledgeStore })
  const personalAgentRepository = new BunPersonalAgentRepository(config.dbPath)
  personalAgentRepository.initialize()
  const personalAgent = new PersonalAgentService({ repository: personalAgentRepository, files: new FilePersonalDocumentStore(config.dataDir), extractor: new PortablePersonalDocumentExtractor(), embeddings, ai, profile, ids: new ShortUuidGenerator() })

  const baseSettingsOperations = new SettingsOperationsService({ chats: chatDrivers, embeddingDrivers, embeddings, index: knowledgeIndex, vectors: vectorRepository, knowledge: knowledgeStore, personal: personalAgent, settings: settingsRepository })
  const settingsOperations = extensions.settingsOperations
    ? extensions.settingsOperations(baseSettingsOperations, extensionContext)
    : baseSettingsOperations

  const interview = new InterviewService({ sessions, states: interviewStates, tasks: taskQueue, ids: new ShortUuidGenerator(), ai, resume, knowledge: knowledgeIndex, knowledgeStore, settings: settingsRepository, profile })
  const recording = new RecordingService({ sessions, tasks: taskQueue, ids: new ShortUuidGenerator(), ai, profile, transcription: transcription.recording })
  const copilotRepository = new BunCopilotRepository(config.dbPath)
  copilotRepository.initialize()

  const voiceprintRepository = new EncryptedFileVoiceprintRepository(config.dataDir, config.voiceprintEncryptionKey)
  const voiceprintDrivers = new TencentVoiceprintDriverFactory()
  const baseVoiceprint = new VoiceprintService(voiceprintRepository, voiceprintDrivers)
  const voiceprint = extensions.voiceprint
    ? extensions.voiceprint({ repository: voiceprintRepository, service: baseVoiceprint, drivers: voiceprintDrivers }, extensionContext)
    : baseVoiceprint

  const copilotAi = new AiService(settingsRepository, platform, quota, chatDrivers, config.copilotLlm)
  const copilotDependencies = { repository: copilotRepository, tasks: taskQueue, ids: new ShortUuidGenerator(), ai: copilotAi, embeddings, profile, resume, settings: settingsRepository, search: new TavilyWebSearchDriver(), asr: new QwenStreamingAsrFactory(), asrConfig: config.copilotAsr }
  const copilotPrep = new CopilotPrepService(copilotDependencies)
  const copilotSessions = new CopilotSessionService({
    repository: copilotRepository,
    ids: new ShortUuidGenerator(),
    reviews: {
      analyzeConversation: (context, input) => recording.analyzeConversation(context, input),
      ensureSubmitted: (context, reviewId) => recording.recoverConversation(context, reviewId),
      async status(context, reviewId) {
        try { return (await interview.task(context, reviewId)).status }
        catch (error) { if (error instanceof AppError && error.status === 404) return undefined; throw error }
      },
    },
  })
  const copilotRealtime = new CopilotRealtimeService(copilotDependencies)
  const migration = new DataMigrationService({ codec: new TarGzipArchiveCodec(), database: new BunDataMigrationRepository(config.dbPath), files: new FileMigrationStore(config.dataDir, config.voiceprintEncryptionKey), profiles: profileRepository, users })

  taskQueue.register('resume_review', (task) => interview.runReviewTask(task))
  taskQueue.register('drill_review', (task) => interview.runReviewTask(task))
  taskQueue.register('jd_review', (task) => interview.runReviewTask(task))
  taskQueue.register('copilot_review', (task) => recording.runAnalysisTask(task))
  taskQueue.register('recording_review', (task) => recording.runAnalysisTask(task))
  taskQueue.register('copilot_prep', (task) => copilotPrep.runPrepTask(task))
  taskQueue.register('retrospective', (task) => profile.runRetrospectiveTask(task))
  if (options.startTasks !== false) await taskQueue.start()

  const { upgradeWebSocket, websocket } = createBunWebSocket()
  const app = createApp({
    auth,
    registration,
    registrationRateLimit,
    settings,
    settingsOperations,
    quota,
    tokens,
    knowledge,
    resume,
    interview,
    profile,
    personalAgent,
    migration,
    recording,
    copilotPrep,
    copilotSessions,
    copilotRealtime,
    websocketUpgrade: upgradeWebSocket,
    voiceprint,
    extendMiddleware: (instance) => extensions.middleware?.(instance, { quota, context: extensionContext }),
    extendRoutes: (instance) => extensions.routes?.(instance, extensionContext),
    webDir: config.webDir,
    trustProxy: config.trustProxy,
  })

  return { app, config, websocket, taskQueue, tokens, quota }
}

export async function startBunServer(options: BootstrapOptions = {}) {
  const { app, config, websocket } = await createBunRuntime(options)
  const server = Bun.serve<BunWebSocketData>(withLongRequestTimeout({
    hostname: config.host,
    port: config.port,
    fetch(request, server) {
      // 长录音转写由适配器自身的截止时间控制，避开 Bun 默认 255 秒空闲断开。
      if (request.method === 'POST' && new URL(request.url).pathname === '/api/recording/transcribe') {
        server.timeout(request, 0)
      }
      return app.fetch(request, server)
    },
    websocket,
  }))
  console.log(JSON.stringify({ event: 'techspar:ready', host: config.host, port: server.port }))
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => { void server.stop(true).finally(() => process.exit(0)) })
  }
  return server
}
