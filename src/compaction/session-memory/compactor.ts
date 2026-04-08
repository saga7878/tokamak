import type { NormalizedMessage } from '../../types/message.js'
import type { SessionMemoryCompactConfig, CompactionResult } from '../../types/compaction.js'
import { DEFAULT_SESSION_MEMORY_CONFIG } from '../../types/compaction.js'
import { estimateMessagesTokens } from '../../token/estimator.js'
import { createCompactBoundaryMessage, createUUID } from '../../utils/message-helpers.js'
import { calculateMessagesToKeepIndex } from './index-calculator.js'

export type SessionMemoryCompactOptions = {
  /** 上一次已摘要消息在 messages 中的 index（-1 = 从未摘要） */
  lastSummarizedIndex: number
  /** 消息列表中最后一个压缩边界的 index（-1 = 无） */
  compactBoundaryIndex?: number
  /** 已生成的会话摘要文本（由外部提供，不在此处调用 LLM） */
  sessionMemorySummary: string
  config?: SessionMemoryCompactConfig
  trigger?: 'auto' | 'manual'
}

/**
 * 会话记忆压缩：利用已有的会话摘要文本，计算保留范围并重组消息列表。
 *
 * 与全量压缩的区别：
 *   - 不需要额外的 LLM API 调用（摘要由外部提供）
 *   - 只保留从 lastSummarizedIndex+1 开始的"近期"消息
 *   - 摘要消息插入在保留消息之前（作为上下文背景）
 *
 * 返回 null 表示无需压缩（保留范围覆盖全部消息）。
 */
export function compactWithSessionMemory(
  messages: NormalizedMessage[],
  options: SessionMemoryCompactOptions,
): CompactionResult | null {
  const config = options.config ?? DEFAULT_SESSION_MEMORY_CONFIG

  const keepIndex = calculateMessagesToKeepIndex(
    messages,
    options.lastSummarizedIndex,
    options.compactBoundaryIndex ?? -1,
    config,
  )

  // keepIndex 指向第一条保留消息；若等于 0 表示保留全部，无需压缩
  if (keepIndex <= 0) return null

  const messagesToKeep = messages.slice(keepIndex)
  const preCompactTokenCount = estimateMessagesTokens(messages)

  // 构建压缩后的消息列表：摘要消息 + 近期消息
  const summaryMessage: NormalizedMessage = {
    uuid: createUUID(),
    role: 'user',
    content: options.sessionMemorySummary,
    timestamp: new Date(),
  }

  const newMessages: NormalizedMessage[] = [summaryMessage, ...messagesToKeep]
  const postCompactTokenCount = estimateMessagesTokens(newMessages)

  return {
    newMessages,
    boundaryMarker: createCompactBoundaryMessage({
      trigger: options.trigger ?? 'auto',
      preCompactTokenCount,
    }),
    preCompactTokenCount,
    postCompactTokenCount,
    trigger: options.trigger ?? 'auto',
  }
}
