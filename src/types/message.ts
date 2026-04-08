export type MessageRole = 'user' | 'assistant' | 'system'

export type TextBlock = {
  type: 'text'
  text: string
}

export type ToolUseBlock = {
  type: 'tool_use'
  id: string
  name: string
  input: Record<string, unknown>
}

export type ToolResultBlock = {
  type: 'tool_result'
  tool_use_id: string
  content: string | ContentBlock[]
  is_error?: boolean
}

export type ImageBlock = {
  type: 'image'
  source: { type: 'base64' | 'url'; data: string; mediaType?: string }
}

/** PDF/文档块（Anthropic document type） */
export type DocumentBlock = {
  type: 'document'
  source: { type: 'base64' | 'url' | 'text'; data?: string; mediaType?: string; text?: string }
  title?: string
}

/** Thinking block（Claude 扩展思考功能，来自 @anthropic-ai/sdk） */
export type ThinkingBlock = {
  type: 'thinking'
  thinking: string
}

/** Redacted thinking block（被审查的思考块，来自 @anthropic-ai/sdk） */
export type RedactedThinkingBlock = {
  type: 'redacted_thinking'
  data: string
}

export type ContentBlock =
  | TextBlock
  | ToolUseBlock
  | ToolResultBlock
  | ImageBlock
  | DocumentBlock
  | ThinkingBlock
  | RedactedThinkingBlock

/**
 * LLM 无关的通用消息格式。所有适配器的输入/输出均使用此类型。
 * message_id 用于标识同一 streaming 响应被拆分为多条的情况（如 thinking blocks）。
 */
export type NormalizedMessage = {
  uuid: string
  role: MessageRole
  content: ContentBlock[] | string
  timestamp: Date
  /** 缓存的 token 估算值，避免重复计算 */
  tokenEstimate?: number | undefined
  /** 同一 API 响应的多条 assistant 消息共享此 ID（streaming 拆分场景） */
  messageId?: string | undefined
  /** 会话 cache 断点标记，仅 Anthropic 支持，其他 LLM 忽略 */
  cacheControl?: { type: 'ephemeral'; ttl?: '1h' | undefined } | undefined
}

/**
 * 插入消息列表的压缩边界标记，用于标识哪些消息是压缩后生成的摘要。
 */
export type CompactBoundaryMessage = {
  uuid: string
  type: 'compact_boundary'
  trigger: 'auto' | 'manual'
  preCompactTokenCount: number
  timestamp: Date
  preservedSegment?: {
    headUuid: string
    anchorUuid: string
    tailUuid: string
  }
}

/** 按一次 API 轮次分组的消息集合（一次 assistant 回复 + 对应的 tool results） */
export type ApiRound = {
  /** 同一 streaming 响应的 messageId，用于识别轮次边界 */
  messageId: string | null
  messages: NormalizedMessage[]
}
