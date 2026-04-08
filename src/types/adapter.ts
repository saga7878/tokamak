import type { NormalizedMessage } from './message.js'
import type { ModelContextConfig } from './context.js'
import type { CacheScope } from './cache.js'
import type { CompactionQualityScore, CompactPromptStrategy } from './compaction.js'

export type GenerateSummaryOptions = {
  maxOutputTokens: number
  /** 可选：指定用于生成摘要的模型（默认使用适配器初始化时的模型） */
  model?: string
}

export type TokenCountResult = {
  tokens: number
  /** true = 来自精确 API 计数；false = 来自本地估算 */
  isExact: boolean
}

/** LLM 适配器抽象基类，屏蔽不同 LLM 的 API 差异 */
export abstract class BaseLLMAdapter {
  // ── 消息格式转换 ─────────────────────────────────────────

  abstract normalizeMessage(raw: unknown): NormalizedMessage
  abstract denormalizeMessages(messages: NormalizedMessage[]): unknown[]

  // ── 模型能力查询 ─────────────────────────────────────────

  abstract getModelConfig(model: string): ModelContextConfig

  /** 是否支持 cache_control（Anthropic 支持，OpenAI 暂不支持） */
  abstract supportsPromptCaching(): boolean

  /** 是否支持 cache_edits API（仅 Anthropic Claude 支持） */
  abstract supportsCacheEditing(): boolean

  // ── Token 计数 ───────────────────────────────────────────

  /**
   * 精确计数（调用 API 或本地 tokenizer）。
   * 返回 null 表示不支持精确计数，调用方应回退到 estimator。
   */
  abstract countTokens(
    messages: NormalizedMessage[],
    tools?: unknown[],
  ): Promise<TokenCountResult | null>

  // ── 压缩摘要生成 ─────────────────────────────────────────

  /**
   * 调用 LLM 对消息列表生成摘要文本。
   * 适配器负责将 NormalizedMessage 转换为 LLM 原生格式后调用 API。
   */
  abstract generateCompactSummary(
    messages: NormalizedMessage[],
    prompt: string,
    options: GenerateSummaryOptions,
  ): Promise<string>

  // ── 缓存标记注入 ─────────────────────────────────────────

  /**
   * 向消息列表注入 cache_control 断点。
   * 不支持 prompt caching 的 LLM（如 OpenAI）应直接返回原始消息。
   */
  abstract injectCacheBreakpoints(
    messages: NormalizedMessage[],
    scope: CacheScope,
  ): NormalizedMessage[]

  // ── 可选：Thinking block 感知的 token 计数 ──────────────────

  /**
   * 当消息包含 thinking blocks 时的 fallback 计数（来自 Claude Code countTokensViaHaikuFallback）。
   * Haiku 模型支持 thinking 4.5+ 的 countTokens，比主模型更快更便宜。
   * 不支持时返回 null，调用方回退到本地估算。
   */
  countTokensWithThinkingFallback?(
    messages: NormalizedMessage[],
    tools?: unknown[],
  ): Promise<TokenCountResult | null>

  // ── 可选：语义嵌入 ────────────────────────────────────────

  /** 返回文本的嵌入向量，用于语义去重。不支持时返回 null。 */
  embedText?(text: string): Promise<number[] | null>

  // ── 可选：压缩质量评估 ────────────────────────────────────

  /** 评估压缩质量（需要调用 LLM）。不支持时返回 null。 */
  evaluateCompactionQuality?(
    originalMessages: NormalizedMessage[],
    summary: string,
  ): Promise<CompactionQualityScore | null>

  // ── Optional: pluggable compact prompt strategy ───────────────────────

  /**
   * Adapter-recommended compact prompt strategy.
   *
   * Default: `undefined`. Callers resolving the prompt strategy fall back
   * through coordinator config → adapter default → hardcoded Claude strategy.
   *
   * Returning `undefined` here (instead of importing and returning
   * `claudeCompactPromptStrategy`) keeps `src/types/adapter.ts` free of any
   * dependency on `src/compaction/`, avoiding a module-layer inversion.
   *
   * Subclasses that want to ship an adapter-specific default (e.g.,
   * `OpenAIAdapter` returning `openaiCompactPromptStrategy`) should override
   * this getter.
   */
  get compactPromptStrategy(): CompactPromptStrategy | undefined {
    return undefined
  }
}
