import type { NormalizedMessage, ContentBlock, ToolResultBlock } from '../types/message.js'

const IMAGE_MAX_TOKEN_SIZE = 2_000

/**
 * 按文件扩展名返回 bytes-per-token 比例。
 * 来自 Claude Code bytesPerTokenForFileType()：
 * 密集 JSON 每个 token 对应约 2 字节（大量单字符 token），其他文本约 4 字节。
 */
export function bytesPerTokenForFileType(fileExtension: string): number {
  switch (fileExtension) {
    case 'json':
    case 'jsonl':
    case 'jsonc':
      return 2
    default:
      return 4
  }
}

/**
 * 粗略估算字符串的 token 数。
 * 移植自 Claude Code roughTokenCountEstimation()。
 *
 * 修正：使用 UTF-8 字节长度而非字符数，防止 CJK/emoji 内容低估。
 * 中文每字符 3 字节，bytesPerToken=4 → 1000 中文字 ≈ 750 tokens（合理）。
 * 之前用 content.length（字符数）→ 1000/4=250 tokens（低估 3 倍）。
 */
export function roughTokenCount(content: string, bytesPerToken = 4): number {
  const byteLength = typeof Buffer !== 'undefined'
    ? Buffer.byteLength(content, 'utf8')
    : new TextEncoder().encode(content).length
  return Math.round(byteLength / bytesPerToken)
}

/** 估算单个 ContentBlock 的 token 数 */
function estimateBlock(block: ContentBlock): number {
  switch (block.type) {
    case 'text':
      return roughTokenCount(block.text)

    case 'tool_use':
      // 名称 + JSON 序列化的 input（来自 Claude Code roughTokenCountEstimationForBlock）
      return roughTokenCount(block.name + JSON.stringify(block.input ?? {}))

    case 'tool_result':
      return estimateToolResult(block)

    case 'image':
      // 文档说明：tokens = (width*height)/750，最大 2000x2000 ≈ 5333 token
      // 使用保守的 2000 估算（与 microCompact.ts 的 IMAGE_MAX_TOKEN_SIZE 一致）
      return IMAGE_MAX_TOKEN_SIZE

    case 'thinking':
      return roughTokenCount(block.thinking)

    case 'redacted_thinking':
      // redacted_thinking 是 base64 编码的数据，按 2 bytes/token 估算（来自 Claude Code）
      return roughTokenCount(block.data, 2)

    default:
      return roughTokenCount(JSON.stringify(block))
  }
}

function estimateToolResult(block: ToolResultBlock): number {
  if (!block.content) return 0
  if (typeof block.content === 'string') {
    return roughTokenCount(block.content)
  }
  return block.content.reduce<number>((sum, item) => {
    if (item.type === 'text') return sum + roughTokenCount(item.text)
    if (item.type === 'image') return sum + IMAGE_MAX_TOKEN_SIZE
    return sum + roughTokenCount(JSON.stringify(item))
  }, 0)
}

/** 估算单条 NormalizedMessage 的 token 数 */
export function estimateMessageTokens(msg: NormalizedMessage): number {
  if (typeof msg.content === 'string') {
    return roughTokenCount(msg.content)
  }
  return (msg.content as ContentBlock[]).reduce<number>(
    (sum, block) => sum + estimateBlock(block),
    0,
  )
}

/**
 * 估算消息列表的总 token 数。
 * 移植自 Claude Code estimateMessageTokens()（microCompact.ts）：
 * 在原始估算值上乘以 4/3 保守系数，防止低估导致压缩触发过晚。
 */
/**
 * 估算消息列表的总 token 数。
 * 修正：包含所有角色（含 system），Claude Code 的系统提示可达 50K+ tokens。
 */
export function estimateMessagesTokens(messages: NormalizedMessage[]): number {
  const raw = messages.reduce<number>((sum, msg) => sum + estimateMessageTokens(msg), 0)
  // 4/3 保守系数（来自 Claude Code，补偿特殊 token、JSON overhead 等）
  return Math.ceil(raw * (4 / 3))
}
