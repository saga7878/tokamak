import type { NormalizedMessage } from '../types/message.js'
import type { BaseLLMAdapter } from '../types/adapter.js'
import type { TokenCountResult } from '../types/adapter.js'
import { estimateMessagesTokens } from './estimator.js'

/**
 * 混合 token 计数器：优先使用精确 API 计数，回退到快速估算。
 *
 * 策略（来自 Claude Code tokenCountWithEstimation 思路）：
 *   1. 若适配器支持精确计数（Anthropic countTokens API），调用精确计数
 *   2. 若精确计数失败或不支持，使用本地估算（带 4/3 保守系数）
 *
 * 注：精确计数有 API 延迟成本，建议只在需要高精度时使用
 * （如压缩决策的最终确认），日常 token 监控使用估算即可。
 */
export class TokenCounter {
  private adapter: BaseLLMAdapter
  /** 缓存最后一次精确计数结果，避免重复调用 */
  private lastExactCount: { messages: NormalizedMessage[]; count: number } | null = null

  constructor(adapter: BaseLLMAdapter) {
    this.adapter = adapter
  }

  /**
   * 快速估算（同步，无 API 调用）。
   * 适合高频调用（如每轮对话前检查是否超阈值）。
   */
  estimate(messages: NormalizedMessage[]): number {
    return estimateMessagesTokens(messages)
  }

  /**
   * 精确计数（异步，可能调用 API）。
   * 若适配器不支持，回退到估算值。
   */
  async count(
    messages: NormalizedMessage[],
    tools?: unknown[],
  ): Promise<TokenCountResult> {
    try {
      const result = await this.adapter.countTokens(messages, tools)
      if (result) {
        this.lastExactCount = { messages, count: result.tokens }
        return result
      }
    } catch {
      // 精确计数失败，回退到估算
    }

    const estimated = this.estimate(messages)
    return { tokens: estimated, isExact: false }
  }

  /**
   * 混合计数：基于上次精确计数 + 新增消息的估算值。
   * 来自 Claude Code tokenCountWithEstimation() 的思路：
   *   total ≈ lastExactCount + estimate(newMessages)
   * 避免频繁的精确 API 调用，同时保持相对准确性。
   */
  countWithEstimation(
    allMessages: NormalizedMessage[],
    lastApiResponseTokens?: number,
  ): number {
    if (lastApiResponseTokens !== undefined) {
      // 最可靠：来自上一次 API 响应的实际 input token 数
      return lastApiResponseTokens
    }

    if (this.lastExactCount) {
      // 基于缓存的精确值 + 新消息的估算差值
      const cachedMessages = this.lastExactCount.messages
      const cachedCount = this.lastExactCount.count

      // 找到新增的消息（在 cachedMessages 之后的部分）
      const newMessages = allMessages.slice(cachedMessages.length)
      if (newMessages.length === 0) return cachedCount

      return cachedCount + this.estimate(newMessages)
    }

    // 无精确基线，完全依赖估算
    return this.estimate(allMessages)
  }
}
