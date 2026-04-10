import { BaseLLMAdapter } from '../../src/types/adapter.js'
import type { GenerateSummaryOptions, TokenCountResult } from '../../src/types/adapter.js'
import type { NormalizedMessage } from '../../src/types/message.js'
import type { ModelContextConfig } from '../../src/types/context.js'
import type { CacheScope } from '../../src/types/cache.js'

export interface ModelConfigOverride {
  contextWindowSize?: number
  maxOutputTokens?: number
  maxCompactOutputTokens?: number
}

/**
 * 装饰器适配器：包裹任意真实 adapter，只重写 getModelConfig。
 *
 * 用途：在 benchmark 的 real 模式下，让 Tokamak 的 ThresholdCalculator 看到一个
 * 被我们定义的"假"上下文窗口，从而在小样本上观察到压缩行为，同时底层真的
 * 调用 DeepSeek / OpenAI 的 API。
 *
 * 对所有其他方法直接委托给 wrapped adapter。
 */
export class OverrideContextWindowAdapter extends BaseLLMAdapter {
  constructor(
    private readonly wrapped: BaseLLMAdapter,
    private readonly override: ModelConfigOverride,
  ) {
    super()
  }

  getModelConfig(model: string): ModelContextConfig {
    const base = this.wrapped.getModelConfig(model)
    return {
      contextWindowSize: this.override.contextWindowSize ?? base.contextWindowSize,
      maxOutputTokens: this.override.maxOutputTokens ?? base.maxOutputTokens,
      maxCompactOutputTokens:
        this.override.maxCompactOutputTokens ?? base.maxCompactOutputTokens,
    }
  }

  normalizeMessage(raw: unknown): NormalizedMessage {
    return this.wrapped.normalizeMessage(raw)
  }

  denormalizeMessages(messages: NormalizedMessage[]): unknown[] {
    return this.wrapped.denormalizeMessages(messages)
  }

  supportsPromptCaching(): boolean {
    return this.wrapped.supportsPromptCaching()
  }

  supportsCacheEditing(): boolean {
    return this.wrapped.supportsCacheEditing()
  }

  async countTokens(
    messages: NormalizedMessage[],
    tools?: unknown[],
  ): Promise<TokenCountResult | null> {
    return this.wrapped.countTokens(messages, tools)
  }

  async generateCompactSummary(
    messages: NormalizedMessage[],
    prompt: string,
    options: GenerateSummaryOptions,
  ): Promise<string> {
    // 全量压缩默认会按 MAX_COMPACT_OUTPUT_TOKENS (20k) 请求 summary，
    // 这里把它夹到 override 所指定的"模型允许的"实际上限，避免底层 SDK 被服务端拒绝，
    // 也避免 summary 被截得太短丢失关键信息。
    const cfg = this.getModelConfig(options.model ?? '')
    const modelCap = cfg.maxOutputTokens
    const compactCap = cfg.maxCompactOutputTokens ?? modelCap
    const capped = Math.min(options.maxOutputTokens, modelCap, compactCap)
    return this.wrapped.generateCompactSummary(messages, prompt, {
      ...options,
      maxOutputTokens: capped,
    })
  }

  injectCacheBreakpoints(
    messages: NormalizedMessage[],
    scope: CacheScope,
  ): NormalizedMessage[] {
    return this.wrapped.injectCacheBreakpoints(messages, scope)
  }
}
