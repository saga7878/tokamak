import type { NormalizedMessage } from '../types/message.js'
import { estimateMessagesTokens } from '../token/estimator.js'

/**
 * Session Memory 提取配置（来自 Claude Code sessionMemoryUtils.ts:18-36）。
 */
export type SessionMemoryExtractionConfig = {
  /** 初始化 session memory 所需的最小 token 数（默认 10_000） */
  minimumMessageTokensToInit: number
  /** 两次提取之间的最小 token 增长（默认 5_000） */
  minimumTokensBetweenUpdate: number
  /** 两次提取之间的最小 tool call 数（默认 3） */
  toolCallsBetweenUpdates: number
}

export const DEFAULT_SESSION_MEMORY_EXTRACTION_CONFIG: SessionMemoryExtractionConfig = {
  minimumMessageTokensToInit: 10_000,
  minimumTokensBetweenUpdate: 5_000,
  toolCallsBetweenUpdates: 3,
}

/**
 * Session Memory 提取状态追踪器。
 *
 * 来自 Claude Code sessionMemory.ts / sessionMemoryUtils.ts：
 * 管理 session memory 的提取时机决策 — 何时初始化、何时更新。
 *
 * 提取触发逻辑（来自 Claude Code sessionMemory.ts:134-181）：
 *   必须同时满足 token 阈值 AND (tool call 阈值 OR 最后一轮无 tool call)
 *   token 阈值是硬性要求，防止频繁提取。
 */
export class SessionMemoryExtractor {
  private config: SessionMemoryExtractionConfig
  private initialized = false
  private tokensAtLastExtraction = 0
  private toolCallsSinceLastExtraction = 0
  private lastExtractionMessageUuid: string | undefined

  constructor(config: Partial<SessionMemoryExtractionConfig> = {}) {
    this.config = {
      ...DEFAULT_SESSION_MEMORY_EXTRACTION_CONFIG,
      ...config,
    }
  }

  /**
   * 判断是否应该触发 session memory 提取（来自 Claude Code shouldExtractMemory）。
   *
   * @param messages 当前消息列表
   * @param hasToolCallsInLastTurn 最后一轮 assistant 是否包含 tool call
   * @returns true = 应该触发提取
   */
  shouldExtract(
    messages: NormalizedMessage[],
    hasToolCallsInLastTurn: boolean,
  ): boolean {
    const currentTokenCount = estimateMessagesTokens(messages)

    // 初始化阈值检查
    if (!this.initialized) {
      if (currentTokenCount < this.config.minimumMessageTokensToInit) {
        return false
      }
      this.initialized = true
    }

    // token 增长阈值（硬性要求）
    const tokensSinceLastExtraction = currentTokenCount - this.tokensAtLastExtraction
    const hasMetTokenThreshold =
      tokensSinceLastExtraction >= this.config.minimumTokensBetweenUpdate

    if (!hasMetTokenThreshold) return false

    // tool call 阈值
    const hasMetToolCallThreshold =
      this.toolCallsSinceLastExtraction >= this.config.toolCallsBetweenUpdates

    // 来自 Claude Code：token 阈值 AND (tool call 阈值 OR 最后一轮无 tool call)
    const shouldExtract =
      (hasMetTokenThreshold && hasMetToolCallThreshold) ||
      (hasMetTokenThreshold && !hasToolCallsInLastTurn)

    if (shouldExtract) {
      const lastMessage = messages[messages.length - 1]
      if (lastMessage?.uuid) {
        this.lastExtractionMessageUuid = lastMessage.uuid
      }
    }

    return shouldExtract
  }

  /**
   * 记录一次 tool call（由调用方在每次 tool 执行后调用）。
   */
  recordToolCall(): void {
    this.toolCallsSinceLastExtraction++
  }

  /**
   * 标记一次提取完成（由调用方在 AI 提取完成后调用）。
   */
  markExtracted(messages: NormalizedMessage[]): void {
    this.tokensAtLastExtraction = estimateMessagesTokens(messages)
    this.toolCallsSinceLastExtraction = 0
  }

  /** 获取上次提取时的 message UUID */
  getLastExtractionMessageUuid(): string | undefined {
    return this.lastExtractionMessageUuid
  }

  /** 重置状态 */
  reset(): void {
    this.initialized = false
    this.tokensAtLastExtraction = 0
    this.toolCallsSinceLastExtraction = 0
    this.lastExtractionMessageUuid = undefined
  }

  /** 是否已初始化 */
  isInitialized(): boolean {
    return this.initialized
  }
}
