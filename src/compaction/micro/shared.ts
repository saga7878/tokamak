import type { NormalizedMessage, ContentBlock, ToolUseBlock } from '../../types/message.js'
import { CLEARED_TOOL_RESULT_MARKER } from '../../utils/message-helpers.js'

/**
 * 可以被微压缩清空的工具集合。
 * 移植自 Claude Code microCompact.ts COMPACTABLE_TOOLS。
 * 这些工具的输出通常较长且可以安全丢弃（读文件、bash 命令、搜索结果等）。
 */
export const COMPACTABLE_TOOLS = new Set([
  'Read',        // FileRead
  'Bash',        // Shell
  'Grep',
  'Glob',
  'WebSearch',
  'WebFetch',
  'Edit',        // FileEdit
  'Write',       // FileWrite
  'str_replace_editor',  // 兼容 OpenAI 工具名
  'str_replace_based_edit_tool',
])

/**
 * 收集消息中所有可压缩工具的 tool_use_id（按出现顺序）。
 * 只扫描 assistant 消息的 tool_use block。
 */
export function collectCompactableToolIds(messages: NormalizedMessage[]): string[] {
  const ids: string[] = []
  for (const msg of messages) {
    if (msg.role !== 'assistant' || typeof msg.content === 'string') continue
    for (const block of msg.content as ContentBlock[]) {
      if (
        block.type === 'tool_use' &&
        COMPACTABLE_TOOLS.has((block as ToolUseBlock).name)
      ) {
        ids.push((block as ToolUseBlock).id)
      }
    }
  }
  return ids
}

/**
 * 将工具 ID 列表分为 keepSet（保留最近 N 条）和 clearSet（其余需清除）。
 * keepRecent 最小值为 1，避免 slice(-0) 的边界情况。
 */
export function partitionToolIds(
  compactableIds: string[],
  keepRecent: number,
): { keepSet: Set<string>; clearSet: Set<string> } {
  const effectiveKeep = Math.max(1, keepRecent)
  const keepSet = new Set(compactableIds.slice(-effectiveKeep))
  const clearSet = new Set(compactableIds.filter(id => !keepSet.has(id)))
  return { keepSet, clearSet }
}

/**
 * 清除 clearSet 中的 tool_result 内容。
 * 将匹配的 tool_result.content 替换为 CLEARED_TOOL_RESULT_MARKER。
 * 返回新消息数组和清除计数。已清除的结果不会重复计数。
 */
export function clearToolResults(
  messages: NormalizedMessage[],
  clearSet: Set<string>,
): { messages: NormalizedMessage[]; clearedCount: number } {
  if (clearSet.size === 0) {
    return { messages, clearedCount: 0 }
  }

  let clearedCount = 0
  let anyTouched = false
  const newMessages = messages.map(msg => {
    if (msg.role !== 'user' || typeof msg.content === 'string') return msg

    let touched = false
    const newContent = (msg.content as ContentBlock[]).map(block => {
      if (
        block.type === 'tool_result' &&
        clearSet.has(block.tool_use_id) &&
        block.content !== CLEARED_TOOL_RESULT_MARKER
      ) {
        touched = true
        clearedCount++
        return { ...block, content: CLEARED_TOOL_RESULT_MARKER }
      }
      return block
    })

    if (!touched) return msg
    anyTouched = true
    return { ...msg, content: newContent }
  })

  if (!anyTouched) {
    return { messages, clearedCount: 0 }
  }
  return { messages: newMessages, clearedCount }
}
