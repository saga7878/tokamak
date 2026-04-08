import type { NormalizedMessage, ContentBlock, ToolUseBlock } from '../types/message.js'
import { djb2Hash } from '../utils/hash.js'
import { ensureToolResultPairing } from '../utils/message-helpers.js'

/** 工具去重配置 */
export type ToolDedupConfig = {
  /** 保留最新的重复调用（默认 true），false 则保留最早的 */
  preserveLatest?: boolean
  /** 自定义输入规范化函数，按工具名称匹配 */
  inputNormalizers?: Map<string, (input: Record<string, unknown>) => Record<string, unknown>>
}

/** 工具去重结果 */
export type ToolDedupResult = {
  /** 是否进行了去重 */
  deduped: boolean
  /** 去重后的消息列表 */
  messages: NormalizedMessage[]
  /** 移除的工具调用数量 */
  removedCount: number
  /** 按工具名称统计移除数量 */
  removedByTool: Map<string, number>
}

/** 工具调用签名 */
type ToolCallSignature = {
  toolUseId: string
  toolName: string
  signature: number
  messageIndex: number
}

/** 默认的工具输入规范化函数 */
const DEFAULT_TOOL_INPUT_NORMALIZERS = new Map<
  string,
  (input: Record<string, unknown>) => Record<string, unknown>
>([
  ['Read', (input) => ({ file_path: input.file_path })],
  ['Bash', (input) => ({ command: input.command })],
  ['Grep', (input) => ({ pattern: input.pattern, path: input.path, glob: input.glob })],
])

/**
 * 工具感知去重：检测并移除重复的工具调用。
 *
 * 扫描 assistant 消息中的 tool_use 块，按规范化后的输入计算签名，
 * 对签名相同的调用只保留一个（默认保留最新的）。
 * 移除的 tool_use 块对应的 tool_result 也会被清理。
 */
export function runToolDedup(
  messages: NormalizedMessage[],
  config: ToolDedupConfig = {},
): ToolDedupResult {
  if (messages.length === 0) {
    return { deduped: false, messages: [], removedCount: 0, removedByTool: new Map() }
  }

  const preserveLatest = config.preserveLatest ?? true
  const normalizers = new Map([...DEFAULT_TOOL_INPUT_NORMALIZERS])
  if (config.inputNormalizers) {
    for (const [name, fn] of config.inputNormalizers) {
      normalizers.set(name, fn)
    }
  }

  // 1. 扫描 assistant 消息中的 tool_use 块，计算签名
  const signatures: ToolCallSignature[] = []
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!
    if (msg.role !== 'assistant' || typeof msg.content === 'string') continue

    for (const block of msg.content as ContentBlock[]) {
      if (block.type !== 'tool_use') continue
      const toolBlock = block as ToolUseBlock

      const normalizer = normalizers.get(toolBlock.name)
      const normalizedInput = normalizer
        ? normalizer(toolBlock.input)
        : toolBlock.input

      const signature = djb2Hash(toolBlock.name + '\0' + JSON.stringify(normalizedInput))
      signatures.push({
        toolUseId: toolBlock.id,
        toolName: toolBlock.name,
        signature,
        messageIndex: i,
      })
    }
  }

  // 2. 按签名分组
  const groups = new Map<number, ToolCallSignature[]>()
  for (const sig of signatures) {
    const group = groups.get(sig.signature)
    if (group) {
      group.push(sig)
    } else {
      groups.set(sig.signature, [sig])
    }
  }

  // 3. 确定要移除的 tool_use ID
  const removeSet = new Set<string>()
  const removedByTool = new Map<string, number>()

  for (const group of groups.values()) {
    if (group.length <= 1) continue

    // 按消息位置排序（index 越大越新）
    group.sort((a, b) => a.messageIndex - b.messageIndex)

    const toRemove = preserveLatest
      ? group.slice(0, -1) // 移除较早的
      : group.slice(1)     // 移除较新的

    for (const sig of toRemove) {
      removeSet.add(sig.toolUseId)
      const count = removedByTool.get(sig.toolName) ?? 0
      removedByTool.set(sig.toolName, count + 1)
    }
  }

  if (removeSet.size === 0) {
    return { deduped: false, messages, removedCount: 0, removedByTool: new Map() }
  }

  // 4. 从消息中过滤掉被移除的 tool_use 块
  const filtered: NormalizedMessage[] = []
  for (const msg of messages) {
    if (typeof msg.content === 'string') {
      filtered.push(msg)
      continue
    }

    const blocks = msg.content as ContentBlock[]
    const newBlocks = blocks.filter(block => {
      if (block.type === 'tool_use') {
        return !removeSet.has((block as ToolUseBlock).id)
      }
      return true
    })

    // 移除空消息
    if (newBlocks.length === 0) continue

    if (newBlocks.length !== blocks.length) {
      filtered.push({ ...msg, content: newBlocks })
    } else {
      filtered.push(msg)
    }
  }

  // 5. 修复 tool_use/tool_result 配对
  const result = ensureToolResultPairing(filtered)

  return {
    deduped: true,
    messages: result,
    removedCount: removeSet.size,
    removedByTool,
  }
}
