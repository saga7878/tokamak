import { BaseLLMAdapter } from '../../src/types/adapter.js'
import type { GenerateSummaryOptions, TokenCountResult } from '../../src/types/adapter.js'
import type { NormalizedMessage } from '../../src/types/message.js'
import type { ModelContextConfig } from '../../src/types/context.js'
import type { CacheScope } from '../../src/types/cache.js'

export interface BenchMockAdapterOptions {
  contextWindow?: number
  maxOutputTokens?: number
  maxCompactOutputTokens?: number
  /**
   * 摘要模式：
   * - 'smart'（默认）：模拟一个指令到位的真实 LLM——它能识别并保留关键信息
   *   （在合成 NIAH 任务里就是 NEEDLE 标记）。代表"Tokamak + 一个够用的摘要模型"的上限。
   * - 'dumb'：返回一条固定的占位摘要，丢失所有细节。代表最差情况下的朴素 LLM 压缩。
   */
  summaryMode?: 'smart' | 'dumb'
}

/**
 * 为 benchmarks 服务的 MockAdapter——不依赖任何真实 LLM。
 *
 * 和 tests/ 下的 MockAdapter 不同，这个版本：
 *   1. 允许用极小的 contextWindow 触发合成样本上的压缩
 *   2. 有 'smart' summary 模式，会把源消息里的 NEEDLE 标记原样抄进摘要，
 *      用来模拟"指令工程到位的 LLM 摘要" —— 让 benchmark 能区分"保留关键信息"
 *      的压缩策略和"一把梭全丢"的朴素截断。
 */
export class BenchMockAdapter extends BaseLLMAdapter {
  private readonly contextWindow: number
  private readonly maxOutputTokens: number
  private readonly maxCompactOutputTokens: number
  private readonly summaryMode: 'smart' | 'dumb'

  constructor(opts: BenchMockAdapterOptions = {}) {
    super()
    this.contextWindow = opts.contextWindow ?? 5_000
    this.maxOutputTokens = opts.maxOutputTokens ?? 500
    this.maxCompactOutputTokens = opts.maxCompactOutputTokens ?? 300
    this.summaryMode = opts.summaryMode ?? 'smart'
  }

  normalizeMessage(raw: unknown): NormalizedMessage {
    return raw as NormalizedMessage
  }

  denormalizeMessages(messages: NormalizedMessage[]): unknown[] {
    return messages
  }

  getModelConfig(_model: string): ModelContextConfig {
    return {
      contextWindowSize: this.contextWindow,
      maxOutputTokens: this.maxOutputTokens,
      maxCompactOutputTokens: this.maxCompactOutputTokens,
    }
  }

  supportsPromptCaching(): boolean {
    return false
  }

  supportsCacheEditing(): boolean {
    return false
  }

  async countTokens(): Promise<TokenCountResult | null> {
    // null → ContextWindowManager 回退到内置 estimator，与 benchmark 的 chars/4 尺子同步
    return null
  }

  async generateCompactSummary(
    messages: NormalizedMessage[],
    _prompt: string,
    _options: GenerateSummaryOptions,
  ): Promise<string> {
    if (this.summaryMode === 'dumb') {
      return '<summary>Conversation compacted.</summary>'
    }

    // Smart mode: 扫描源消息，把 NEEDLE 标记原样抄进摘要。
    // 这模拟了一个指令良好的真实 LLM——它被要求"保留所有看似关键/唯一的标识符"。
    const needles = new Set<string>()
    for (const m of messages) {
      const text =
        typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')
      const matches = text.matchAll(/NEEDLE:([A-Za-z0-9-]+)/g)
      for (const match of matches) {
        if (match[1]) needles.add(match[1])
      }
    }
    const preserved =
      needles.size > 0
        ? ` Key identifiers preserved: ${[...needles].map((n) => `NEEDLE:${n}`).join(', ')}.`
        : ''
    return `<summary>Earlier conversation summarized.${preserved}</summary>`
  }

  injectCacheBreakpoints(
    messages: NormalizedMessage[],
    _scope: CacheScope,
  ): NormalizedMessage[] {
    return messages
  }
}
