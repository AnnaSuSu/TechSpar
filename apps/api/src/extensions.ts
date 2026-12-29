import type { OpenAPIHono } from '@hono/zod-openapi'
import type {
  LongTranscriptionUseCases,
  PlatformProviderConfig,
  ProviderSettingsRepository,
  QuotaUseCases,
  SettingsOperationsUseCases,
  SettingsUseCases,
  ShortTranscriptionUseCases,
  TokenService,
  VoiceprintDriverFactory,
  VoiceprintRepository,
  VoiceprintUseCases,
} from '@techspar/core'

export type ExtensionContext = {
  dbPath: string
  tokens: TokenService
  env: Record<string, string | undefined>
  platform: PlatformProviderConfig
}

export type TranscriptionServices = {
  recording: LongTranscriptionUseCases
  short: ShortTranscriptionUseCases
}

/** 部署方可选注入的扩展。内置装配之外的行为都从这里进来，核心代码不感知具体实现。 */
export type Extensions = {
  /** 启动前校验必需的服务端配置，失败时直接抛错阻止启动。 */
  assertConfig?(context: ExtensionContext): void
  /** 包装或替换默认配额策略，用于自定义计费规则。 */
  quota?(base: QuotaUseCases, context: ExtensionContext): QuotaUseCases
  /** 包装 ProviderSettingsRepository（如托管部署覆盖可选服务或禁止个人配置）。 */
  settingsRepository?(base: ProviderSettingsRepository, context: ExtensionContext): ProviderSettingsRepository
  /** 包装 SettingsUseCases。 */
  settings?(base: SettingsUseCases, context: ExtensionContext): SettingsUseCases
  /** 包装 SettingsOperationsUseCases。 */
  settingsOperations?(base: SettingsOperationsUseCases, context: ExtensionContext): SettingsOperationsUseCases
  /** 包装声纹仓储与服务。 */
  voiceprint?(
    base: { repository: VoiceprintRepository; service: VoiceprintUseCases; drivers: VoiceprintDriverFactory },
    context: ExtensionContext,
  ): VoiceprintUseCases
  /** 包装或替换录音/短语音转写服务。 */
  transcription?(
    base: TranscriptionServices,
    deps: { quota: QuotaUseCases; context: ExtensionContext },
  ): TranscriptionServices
  /** 在内置路由之前注册中间件。 */
  middleware?(app: OpenAPIHono, deps: { quota: QuotaUseCases; context: ExtensionContext }): void
  /** 在内置路由注册完成后、静态前端兜底之前追加路由。 */
  routes?(app: OpenAPIHono, context: ExtensionContext): void
}

/**
 * 加载 TECHSPAR_EXTENSIONS 指向的模块。
 *
 * 没配置就是没扩展；配置了却加载失败必须抛出——静默降级会让计费策略无声失效，
 * 那种故障在生产上极难察觉。
 */
export async function loadExtensions(specifier: string | undefined): Promise<Extensions> {
  const target = specifier?.trim()
  if (!target) return {}
  const module = (await import(target)) as { default?: Extensions }
  if (!module.default) throw new Error(`扩展模块 ${target} 必须默认导出 Extensions`)
  return module.default
}
