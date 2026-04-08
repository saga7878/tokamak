import type { NormalizedMessage, ContentBlock, ToolResultBlock } from '../../types/message.js'

/**
 * 移植自 Claude Code adjustIndexToPreserveAPIInvariants()
 *
 * 确保压缩起点不会导致以下 API 错误：
 *   Step 1 — tool_use/tool_result 配对：若保留范围内有 tool_result，
 *             其对应的 tool_use 必须也在保留范围内，否则 API 报 400。
 *   Step 2 — thinking block 不被孤立：同一 message.id 的 assistant 消息
 *             （streaming 导致 thinking blocks 被拆分为多条）必须一起保留，
 *             否则 normalizeMessagesForAPI 合并后 thinking block 丢失。
 *
 * 来自 Claude Code 的真实 bug 修复注释（保留供参考）：
 *   Tool pair scenario:
 *     Index N:   assistant, message.id: X, content: [thinking]
 *     Index N+1: assistant, message.id: X, content: [tool_use: ORPHAN_ID]
 *     Index N+2: assistant, message.id: X, content: [tool_use: VALID_ID]
 *     Index N+3: user, content: [tool_result: ORPHAN_ID, tool_result: VALID_ID]
 *   If startIndex = N+2, old code would produce API error.
 */
export function adjustIndexToPreserveAPIInvariants(
  messages: NormalizedMessage[],
  startIndex: number,
): number {
  if (startIndex <= 0 || startIndex >= messages.length) {
    return startIndex
  }

  let adjustedIndex = startIndex

  // ── Step 1: tool_use/tool_result 配对 ────────────────────────────────────

  // 收集保留范围内所有 tool_result 引用的 tool_use_id
  const allToolResultIds: string[] = []
  for (let i = startIndex; i < messages.length; i++) {
    const msg = messages[i]!
    allToolResultIds.push(...getToolResultIds(msg))
  }

  if (allToolResultIds.length > 0) {
    // 收集保留范围内已有的 tool_use id（不需要再往前找）
    const toolUseIdsInKeptRange = new Set<string>()
    for (let i = adjustedIndex; i < messages.length; i++) {
      const msg = messages[i]!
      if (msg.role === 'assistant') {
        for (const id of getToolUseIds(msg)) {
          toolUseIdsInKeptRange.add(id)
        }
      }
    }

    // 只寻找保留范围内缺失的 tool_use
    const neededToolUseIds = new Set(
      allToolResultIds.filter(id => !toolUseIdsInKeptRange.has(id)),
    )

    // 向前扫描，找到缺失的 tool_use 所在消息
    for (let i = adjustedIndex - 1; i >= 0 && neededToolUseIds.size > 0; i--) {
      const msg = messages[i]!
      if (hasToolUseWithIds(msg, neededToolUseIds)) {
        adjustedIndex = i
        // 从 neededToolUseIds 中移除已找到的 id
        for (const id of getToolUseIds(msg)) {
          neededToolUseIds.delete(id)
        }
      }
    }
  }

  // ── Step 2: thinking block 不被孤立 ──────────────────────────────────────

  // 收集保留范围内所有 assistant 消息的 messageId
  const messageIdsInKeptRange = new Set<string>()
  for (let i = adjustedIndex; i < messages.length; i++) {
    const msg = messages[i]!
    if (msg.role === 'assistant' && msg.messageId) {
      messageIdsInKeptRange.add(msg.messageId)
    }
  }

  // 向前扫描，找到与保留范围共享 messageId 的 assistant 消息（含 thinking blocks）
  for (let i = adjustedIndex - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (
      msg.role === 'assistant' &&
      msg.messageId &&
      messageIdsInKeptRange.has(msg.messageId)
    ) {
      adjustedIndex = i
    }
  }

  return adjustedIndex
}

// ── 内部辅助函数 ─────────────────────────────────────────────────────────────

function getToolResultIds(msg: NormalizedMessage): string[] {
  if (typeof msg.content === 'string') return []
  return (msg.content as ContentBlock[])
    .filter((b): b is ToolResultBlock => b.type === 'tool_result')
    .map(b => b.tool_use_id)
}

function getToolUseIds(msg: NormalizedMessage): string[] {
  if (typeof msg.content === 'string') return []
  return (msg.content as ContentBlock[])
    .filter(b => b.type === 'tool_use')
    .map(b => (b as { type: 'tool_use'; id: string }).id)
}

function hasToolUseWithIds(msg: NormalizedMessage, ids: Set<string>): boolean {
  if (msg.role !== 'assistant' || typeof msg.content === 'string') return false
  return (msg.content as ContentBlock[]).some(
    b => b.type === 'tool_use' && ids.has((b as { type: 'tool_use'; id: string }).id),
  )
}
