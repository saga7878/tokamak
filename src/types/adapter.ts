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

  // ── 可选：可插拔 compact prompt 策略 ────────────────────────────────────

  /**
   * 适配器推荐的 compact prompt 策略（不感知模型，向后兼容）。
   *
   * 默认返回 `undefined`。解析链优先使用 `compactPromptStrategyFor`（模型感知版），
   * 此 getter 保留是为了向后兼容——子类若只覆盖此 getter 而不覆盖
   * `compactPromptStrategyFor`，仍能正常工作（通过默认实现委托）。
   */
  get compactPromptStrategy(): CompactPromptStrategy | undefined {
    return undefined
  }

  /**
   * 根据有效压缩模型解析 compact prompt 策略（模型感知版）。
   *
   * 默认实现委托给 `this.compactPromptStrategy`（忽略 model 参数），
   * 因此已覆盖 getter 的子类无需改动。
   *
   * 子类可 override 此方法以实现模型感知的策略选择（例如：
   * `OpenAIAdapter` 仅对 OpenAI 系列模型返回 `openaiCompactPromptStrategy`，
   * 对未知 / 兼容网关的非 OpenAI 模型返回 `undefined`，使其回退到 Claude 策略）。
   *
   * @param model 实际用于压缩的模型 ID（`options.model ?? adapter 默认模型`）。
   *              传 `undefined` 表示使用适配器默认模型。
   */
  compactPromptStrategyFor(model?: string): CompactPromptStrategy | undefined {
    void model  // default: model-agnostic, delegate to getter
    return this.compactPromptStrategy
  }
}
