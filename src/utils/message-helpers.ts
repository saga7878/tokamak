import { randomUUID } from 'node:crypto'
import type { NormalizedMessage, ContentBlock, CompactBoundaryMessage, ToolUseBlock, ToolResultBlock } from '../types/message.js'

export function createUUID(): string {
  return randomUUID()
}

/** 类型守卫：获取消息的 ContentBlock[] 内容，string 或 null/undefined 返回空数组 */
export function getContentBlocks(msg: NormalizedMessage): ContentBlock[] {
  if (!msg.content || typeof msg.content === 'string') return []
  return msg.content as ContentBlock[]
}

/** 从消息内容中提取纯文本 */
export function extractText(msg: NormalizedMessage): string {
  if (typeof msg.content === 'string') return msg.content
  return (msg.content as ContentBlock[])
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
    .map(b => b.text)
    .join('\n')
}

/** 消息是否包含文本内容（用于 minTextBlockMessages 计数） */
export function hasTextContent(msg: NormalizedMessage): boolean {
  if (typeof msg.content === 'string') return msg.content.length > 0
  return (msg.content as ContentBlock[]).some(b => b.type === 'text')
}

/** 收集消息中所有 tool_use 的 ID */
export function collectToolUseIds(messages: NormalizedMessage[]): Set<string> {
  const ids = new Set<string>()
  for (const msg of messages) {
    if (typeof msg.content === 'string') continue
    for (const block of msg.content as ContentBlock[]) {
      if (block.type === 'tool_use') ids.add(block.id)
    }
  }
  return ids
}

/** 收集消息中所有 tool_result 引用的 tool_use_id */
export function collectToolResultIds(messages: NormalizedMessage[]): Set<string> {
  const ids = new Set<string>()
  for (const msg of messages) {
    if (typeof msg.content === 'string') continue
    for (const block of msg.content as ContentBlock[]) {
      if (block.type === 'tool_result') ids.add(block.tool_use_id)
    }
  }
  return ids
}

/** 消息是否包含指定 tool_use_id 对应的 tool_use block */
export function hasToolUseForIds(msg: NormalizedMessage, ids: Set<string>): boolean {
  if (typeof msg.content === 'string') return false
  return (msg.content as ContentBlock[]).some(
    (b): b is ToolUseBlock => b.type === 'tool_use' && ids.has(b.id),
  )
}

/** 从 Set 中移除消息里所有匹配到的 tool_use id */
export function removeMatchedToolUseIds(msg: NormalizedMessage, ids: Set<string>): void {
  if (typeof msg.content === 'string') return
  for (const block of msg.content as ContentBlock[]) {
    if (block.type === 'tool_use') ids.delete(block.id)
  }
}

/** 创建压缩边界标记消息 */
export function createCompactBoundaryMessage(options: {
  trigger: 'auto' | 'manual'
  preCompactTokenCount: number
}): CompactBoundaryMessage {
  return {
    uuid: createUUID(),
    type: 'compact_boundary',
    trigger: options.trigger,
    preCompactTokenCount: options.preCompactTokenCount,
    timestamp: new Date(),
  }
}

/**
 * 找到最后一个压缩边界标记之后的第一个消息 index（-1 表示没有边界）。
 *
 * 检测方式：压缩后的第一条消息是包含 <context> 标签的 user 消息（由 wrapSummaryAsContext 生成）。
 * 这比之前使用未设置的 _compactBoundary 属性更可靠。
 */
export function findLastCompactBoundaryIndex(messages: NormalizedMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (
      msg &&
      msg.role === 'user' &&
      typeof msg.content === 'string' &&
      msg.content.startsWith('<context>')
    ) {
      return i
    }
  }
  return -1
}

/** 将 tool_result 的内容替换为清空占位符 */
export const CLEARED_TOOL_RESULT_MARKER = '[Old tool result content cleared]'

export function clearToolResultContent(block: ToolResultBlock): ToolResultBlock {
  return { ...block, content: CLEARED_TOOL_RESULT_MARKER }
}

/**
 * 修复畸形的 tool_use/tool_result 配对（来自 Claude Code ensureToolResultPairing）。
 *
 * 确保每个 tool_use 都有对应的 tool_result，每个 tool_result 都有对应的 tool_use。
 * 孤立的 tool_use 补插空 tool_result，孤立的 tool_result 被移除。
 * 用于压缩/截断后消息可能被打断的场景。
 */
export function ensureToolResultPairing(messages: NormalizedMessage[]): NormalizedMessage[] {
  // 收集所有 tool_use IDs 和 tool_result 引用的 IDs
  const toolUseIds = new Set<string>()
  const toolResultRefs = new Set<string>()

  for (const msg of messages) {
    if (typeof msg.content === 'string') continue
    for (const block of msg.content as ContentBlock[]) {
      if (block.type === 'tool_use') toolUseIds.add(block.id)
      if (block.type === 'tool_result') toolResultRefs.add(block.tool_use_id)
    }
  }

  // 找出孤立的 tool_use（有 use 无 result）
  const orphanedToolUses = new Set<string>()
  for (const id of toolUseIds) {
    if (!toolResultRefs.has(id)) orphanedToolUses.add(id)
  }

  // 找出孤立的 tool_result（有 result 无 use）
  const orphanedToolResults = new Set<string>()
  for (const id of toolResultRefs) {
    if (!toolUseIds.has(id)) orphanedToolResults.add(id)
  }

  if (orphanedToolUses.size === 0 && orphanedToolResults.size === 0) {
    return messages
  }

  const result: NormalizedMessage[] = []

  for (const msg of messages) {
    // 移除包含孤立 tool_result 的块
    if (typeof msg.content !== 'string' && orphanedToolResults.size > 0) {
      const filtered = (msg.content as ContentBlock[]).filter(
        block => !(block.type === 'tool_result' && orphanedToolResults.has(block.tool_use_id)),
      )
      // 如果过滤后消息为空，跳过这条消息
      if (filtered.length === 0) continue
      if (filtered.length !== (msg.content as ContentBlock[]).length) {
        result.push({ ...msg, content: filtered })
        continue
      }
    }
    result.push(msg)
  }

  // 为孤立的 tool_use 补插空 tool_result
  if (orphanedToolUses.size > 0) {
    const toolResultBlocks: ContentBlock[] = Array.from(orphanedToolUses).map(id => ({
      type: 'tool_result' as const,
      tool_use_id: id,
      content: '[tool result unavailable — conversation was compacted]',
    }))

    result.push({
      uuid: createUUID(),
      role: 'user',
      content: toolResultBlocks,
      timestamp: new Date(),
    })
  }

  return result
}

/**
 * 组装压缩后的完整消息列表（来自 Claude Code compact.ts:330-338 buildPostCompactMessages）。
 * 确保所有代码路径使用一致的消息顺序。
 */
export function buildPostCompactMessages(result: {
  newMessages: NormalizedMessage[]
  attachments?: NormalizedMessage[]
  hookResults?: NormalizedMessage[]
}): NormalizedMessage[] {
  return [
    ...result.newMessages,
    ...(result.attachments ?? []),
    ...(result.hookResults ?? []),
  ]
}

/**
 * 检查消息是否包含 thinking block（Claude 扩展思考功能）。
 * 来自 Claude Code hasThinkingBlocks()。
 */
export function hasThinkingBlocks(msg: NormalizedMessage): boolean {
  if (typeof msg.content === 'string') return false
  return (msg.content as ContentBlock[]).some(b => b.type === 'thinking')
}

/**
 * 检查消息列表中是否有任何消息包含 thinking blocks。
 */
export function anyHasThinkingBlocks(messages: NormalizedMessage[]): boolean {
  return messages.some(hasThinkingBlocks)
}

/**
 * 压缩前剥离 image/document 媒体块，替换为文本占位符（来自 Claude Code stripImagesFromMessages）。
 * 行为：
 *   - image → { type: 'text', text: '[image]' }
 *   - document → { type: 'text', text: '[document]' }
 *   - tool_result 内嵌的 image/document 同样替换（不完全移除，保留结构完整性）
 */
export function stripImages(messages: NormalizedMessage[]): NormalizedMessage[] {
  return messages.map(msg => {
    if (typeof msg.content === 'string') return msg

    let changed = false
    const content = (msg.content as ContentBlock[]).flatMap(block => {
      if (block.type === 'image') {
        changed = true
        return [{ type: 'text' as const, text: '[image]' }]
      }
      if (block.type === 'document') {
        changed = true
        return [{ type: 'text' as const, text: '[document]' }]
      }
      // 压缩前剥离 thinking/redacted_thinking blocks（来自 Claude Code）
      // 这些块对摘要生成无价值且浪费 token，可能触发 PTL
      if (block.type === 'thinking') {
        changed = true
        return [{ type: 'text' as const, text: '[thinking]' }]
      }
      if (block.type === 'redacted_thinking') {
        changed = true
        return [{ type: 'text' as const, text: '[redacted_thinking]' }]
      }
      // tool_result 内可能嵌套 image/document
      if (
        block.type === 'tool_result' &&
        Array.isArray((block as ToolResultBlock).content)
      ) {
        const toolBlock = block as ToolResultBlock
        const nested = toolBlock.content as ContentBlock[]
        let toolChanged = false
        const newNested = nested.map(item => {
          if (item.type === 'image') { toolChanged = true; return { type: 'text' as const, text: '[image]' } }
          if (item.type === 'document') { toolChanged = true; return { type: 'text' as const, text: '[document]' } }
          return item
        })
        if (toolChanged) {
          changed = true
          return [{ ...toolBlock, content: newNested }]
        }
      }
      return [block]
    })

    return changed ? { ...msg, content } : msg
  })
}
