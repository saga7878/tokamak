import type { NormalizedMessage, ContentBlock } from '../types/message.js'
import { estimateMessageTokens } from '../token/estimator.js'

/**
 * 上下文 token 分解分析结果（来自 Claude Code analyzeContext）。
 * 用于遥测和调试，了解 token 如何分布在不同类型的内容中。
 */
export type ContextAnalysis = {
  /** 总估算 token 数 */
  totalTokens: number
  /** 消息总数 */
  messageCount: number
  /** 按角色分布 */
  byRole: {
    user: number
    assistant: number
    system: number
  }
  /** 按内容类型分布 */
  byContentType: {
    text: number
    toolUse: number
    toolResult: number
    image: number
    thinking: number
    other: number
  }
  /** Tool result 的详细分解 */
  toolResults: {
    count: number
    totalTokens: number
    /** 已清空的 tool result 数量 */
    clearedCount: number
  }
  /** 最大单条消息 token 数 */
  largestMessageTokens: number
  /** 最后一次压缩边界之后的消息数 */
  messagesSinceLastCompact: number
}

/**
 * 分析消息列表的 token 分布（来自 Claude Code analyzeContext）。
 * 主要用于遥测事件和调试。
 */
export function analyzeContext(messages: NormalizedMessage[]): ContextAnalysis {
  const byRole = { user: 0, assistant: 0, system: 0 }
  const byContentType = { text: 0, toolUse: 0, toolResult: 0, image: 0, thinking: 0, other: 0 }
  const toolResults = { count: 0, totalTokens: 0, clearedCount: 0 }
  let largestMessageTokens = 0
  let messagesSinceLastCompact = 0
  let foundCompactBoundary = false

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (!foundCompactBoundary) {
      if ((msg as unknown as { _compactBoundary?: boolean })._compactBoundary) {
        foundCompactBoundary = true
      } else {
        messagesSinceLastCompact++
      }
    }
  }
  if (!foundCompactBoundary) messagesSinceLastCompact = messages.length

  let totalTokens = 0

  for (const msg of messages) {
    const msgTokens = estimateMessageTokens(msg)
    totalTokens += msgTokens
    if (msgTokens > largestMessageTokens) largestMessageTokens = msgTokens

    // 按角色统计
    if (msg.role === 'user') byRole.user += msgTokens
    else if (msg.role === 'assistant') byRole.assistant += msgTokens
    else byRole.system += msgTokens

    // 按内容类型统计
    if (typeof msg.content === 'string') {
      byContentType.text += msgTokens
    } else {
      for (const block of msg.content as ContentBlock[]) {
        // 粗略估算每个块的 token（不重复计算，按比例分配）
        switch (block.type) {
          case 'text':
            byContentType.text += Math.round(block.text.length / 4)
            break
          case 'tool_use':
            byContentType.toolUse += Math.round(
              (block.name.length + JSON.stringify(block.input ?? {}).length) / 4,
            )
            break
          case 'tool_result': {
            const content = typeof block.content === 'string' ? block.content : JSON.stringify(block.content)
            const tokens = Math.round(content.length / 4)
            byContentType.toolResult += tokens
            toolResults.count++
            toolResults.totalTokens += tokens
            if (content === '[Old tool result content cleared]') {
              toolResults.clearedCount++
            }
            break
          }
          case 'image':
            byContentType.image += 2000
            break
          case 'thinking':
          case 'redacted_thinking':
            byContentType.thinking += Math.round(
              ('thinking' in block ? block.thinking.length : block.data.length) / 4,
            )
            break
          default:
            byContentType.other += Math.round(JSON.stringify(block).length / 4)
        }
      }
    }
  }

  return {
    totalTokens,
    messageCount: messages.length,
    byRole,
    byContentType,
    toolResults,
    largestMessageTokens,
    messagesSinceLastCompact,
  }
}
