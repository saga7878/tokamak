import type { NormalizedMessage } from '../../types/message.js'
import type { SessionMemoryCompactConfig } from '../../types/compaction.js'
import { DEFAULT_SESSION_MEMORY_CONFIG } from '../../types/compaction.js'
import { estimateMessageTokens } from '../../token/estimator.js'
import { hasTextContent } from '../../utils/message-helpers.js'
import { adjustIndexToPreserveAPIInvariants } from './invariant-adjuster.js'

/**
 * 移植自 Claude Code calculateMessagesToKeepIndex()
 *
 * 计算压缩后应保留的消息起始索引。
 * 从 lastSummarizedIndex + 1 开始，向前扩展直到满足最小约束或触及 maxTokens 上限。
 *
 * 约束（来自 SessionMemoryCompactConfig）：
 *   - minTokens: 保留消息的最少 token 数（默认 10_000）
 *   - minTextBlockMessages: 保留消息中至少含文本的消息数（默认 5）
 *   - maxTokens: 保留消息的最多 token 数（硬性上限，默认 40_000）
 *
 * @param messages     完整的消息列表
 * @param lastSummarizedIndex  上一次摘要的最后一条消息的索引（-1 表示从未摘要过）
 * @param compactBoundaryIndex  消息列表中最后一个压缩边界的索引（-1 表示无）
 * @param config       可选配置，默认使用 DEFAULT_SESSION_MEMORY_CONFIG
 */
export function calculateMessagesToKeepIndex(
  messages: NormalizedMessage[],
  lastSummarizedIndex: number,
  compactBoundaryIndex = -1,
  config: SessionMemoryCompactConfig = DEFAULT_SESSION_MEMORY_CONFIG,
): number {
  if (messages.length === 0) return 0

  // 从 lastSummarizedIndex 之后的第一条消息开始
  let startIndex =
    lastSummarizedIndex >= 0 ? lastSummarizedIndex + 1 : messages.length

  // 计算当前 [startIndex, end) 范围内的 token 数和含文本消息数
  let totalTokens = 0
  let textBlockMessageCount = 0
  for (let i = startIndex; i < messages.length; i++) {
    const msg = messages[i]!
    totalTokens += estimateMessageTokens(msg)
    if (hasTextContent(msg)) textBlockMessageCount++
  }

  // 已超 maxTokens 上限，直接返回（不再向前扩展）
  if (totalTokens >= config.maxTokens) {
    return adjustIndexToPreserveAPIInvariants(messages, startIndex)
  }

  // 已满足双重最小值，直接返回
  if (
    totalTokens >= config.minTokens &&
    textBlockMessageCount >= config.minTextBlockMessages
  ) {
    return adjustIndexToPreserveAPIInvariants(messages, startIndex)
  }

  // 向前扩展，floor 为最后一个压缩边界之后（避免跨越边界去读历史摘要）
  const floor = compactBoundaryIndex >= 0 ? compactBoundaryIndex + 1 : 0
  for (let i = startIndex - 1; i >= floor; i--) {
    const msg = messages[i]!
    totalTokens += estimateMessageTokens(msg)
    if (hasTextContent(msg)) textBlockMessageCount++
    startIndex = i

    if (totalTokens >= config.maxTokens) break

    if (
      totalTokens >= config.minTokens &&
      textBlockMessageCount >= config.minTextBlockMessages
    ) {
      break
    }
  }

  return adjustIndexToPreserveAPIInvariants(messages, startIndex)
}
