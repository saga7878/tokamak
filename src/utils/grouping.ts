import type { NormalizedMessage, ApiRound } from '../types/message.js'

/**
 * 按 API 轮次边界分组消息。
 *
 * 移植自 Claude Code grouping.ts：
 * 每当出现新的 assistant 响应（messageId 与上一条不同）时触发边界。
 * 同一 streaming 响应的多条 assistant 消息共享同一 messageId（包含 thinking blocks
 * 被拆分的情况），因此它们会被正确归入同一组。
 *
 * 约定：
 *   - 保留 messageId 相同的 assistant 消息（streaming 拆分场景）归入一组
 *   - tool_result 跟在其对应的 tool_use 之后，同属同一轮次
 *   - 轮次边界是合法的压缩分割点（API 要求每个 tool_use 在下一个 assistant 轮次前解决）
 */
export function groupMessagesByApiRound(messages: NormalizedMessage[]): ApiRound[] {
  const groups: ApiRound[] = []
  let currentMessages: NormalizedMessage[] = []
  let lastAssistantMessageId: string | undefined

  for (const msg of messages) {
    const isNewAssistantRound =
      msg.role === 'assistant' &&
      currentMessages.length > 0 &&
      // messageId 为 undefined 时（无 streaming 标识），每个 assistant 消息均视为新轮次；
      // messageId 有值时，与上一条不同才分组（同一 streaming 响应共享相同 messageId）
      (msg.messageId === undefined || msg.messageId !== lastAssistantMessageId)

    if (isNewAssistantRound) {
      groups.push({
        messageId: lastAssistantMessageId ?? null,
        messages: currentMessages,
      })
      currentMessages = [msg]
    } else {
      currentMessages.push(msg)
    }

    if (msg.role === 'assistant') {
      lastAssistantMessageId = msg.messageId
    }
  }

  if (currentMessages.length > 0) {
    groups.push({
      messageId: lastAssistantMessageId ?? null,
      messages: currentMessages,
    })
  }

  return groups
}

/** 将 ApiRound[] 展平回 NormalizedMessage[] */
export function flattenApiRounds(rounds: ApiRound[]): NormalizedMessage[] {
  return rounds.flatMap(r => r.messages)
}
