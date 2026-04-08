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
 */
export class TokenCounter {
  private adapter: BaseLLMAdapter
  /**
   * 缓存最后一次精确计数结果。
   * 使用最后一条消息的 uuid 作为 anchor，而非数组引用/长度，
   * 这样压缩替换整个数组后缓存自动失效。
   */
  private lastExactCount: {
    anchorUuid: string
    anchorIndex: number
    count: number
    messageCount: number
  } | null = null

  constructor(adapter: BaseLLMAdapter) {
    this.adapter = adapter
  }

  /** 快速估算（同步，无 API 调用） */
  estimate(messages: NormalizedMessage[]): number {
    return estimateMessagesTokens(messages)
  }

  /** 精确计数（异步，可能调用 API） */
  async count(
    messages: NormalizedMessage[],
    tools?: unknown[],
  ): Promise<TokenCountResult> {
    try {
      const result = await this.adapter.countTokens(messages, tools)
      if (result) {
        this.cacheExactCount(messages, result.tokens)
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
   *
   * 关键修复：使用 uuid anchor 而非数组长度比对。
   * 压缩后消息数组完全替换（长度变短、uuid 不同），
   * anchor 找不到时缓存自动失效，回退到纯估算。
   */
  countWithEstimation(
    allMessages: NormalizedMessage[],
    lastApiResponseTokens?: number,
  ): number {
    if (lastApiResponseTokens !== undefined) {
      return lastApiResponseTokens
    }

    if (this.lastExactCount) {
      const { anchorUuid, anchorIndex, count: cachedCount, messageCount } = this.lastExactCount

      // 快速路径：消息数量未变且 anchor 位置匹配
      if (
        allMessages.length === messageCount &&
        allMessages[anchorIndex]?.uuid === anchorUuid
      ) {
        return cachedCount
      }

      // 慢速路径：在当前数组中查找 anchor
      const foundIndex = allMessages.findIndex(m => m.uuid === anchorUuid)
      if (foundIndex >= 0) {
        // anchor 之后的是新消息
        const newMessages = allMessages.slice(foundIndex + 1)
        if (newMessages.length === 0) return cachedCount
        return cachedCount + this.estimate(newMessages)
      }

      // anchor 不在当前数组中 → 压缩发生了，缓存失效
      this.lastExactCount = null
    }

    return this.estimate(allMessages)
  }

  /** 清除缓存（压缩后调用方也可以主动清除） */
  invalidateCache(): void {
    this.lastExactCount = null
  }

  private cacheExactCount(messages: NormalizedMessage[], count: number): void {
    const last = messages[messages.length - 1]
    if (last) {
      this.lastExactCount = {
        anchorUuid: last.uuid,
        anchorIndex: messages.length - 1,
        count,
        messageCount: messages.length,
      }
    }
  }
}
