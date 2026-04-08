import type { RecompactionInfo, QuerySource, CompactionUsage } from '../types/compaction.js'

/**
 * 压缩遥测事件类型（对齐 Claude Code tengu_* 事件）。
 */
export type CompactTelemetryEvent =
  | FullCompactEvent
  | MicroCompactEvent
  | SessionMemoryCompactEvent
  | PartialCompactEvent
  | AutoCompactFailedEvent

/**
 * 全量压缩事件（对齐 Claude Code tengu_compact，compact.ts:521-570）。
 */
export type FullCompactEvent = {
  type: 'full_compact'
  isAutoCompact: boolean
  preCompactTokenCount: number
  postCompactTokenCount: number
  /** 精确的 post-compact token（包含重注入后），对应 truePostCompactTokenCount */
  truePostCompactTokenCount?: number
  messagesSummarized: number
  /** 压缩 API 调用本身的 token 用量 */
  compactionUsage?: CompactionUsage
  /** 压缩诊断元数据 */
  recompactionInfo?: RecompactionInfo
  /** 查询来源（来自 Claude Code querySource） */
  querySource?: QuerySource
  /** 查询链 ID（跨 agent 追踪） */
  queryChainId?: string
  /** 查询嵌套深度 */
  queryDepth?: number
  timestamp: Date
}

/**
 * 微压缩事件（对齐 Claude Code tengu_cached_microcompact / tengu_time_based_microcompact）。
 */
export type MicroCompactEvent = {
  type: 'micro_compact'
  variant: 'time_based' | 'cache_edit'
  toolsCleared: number
  /** 时间微压缩的触发间隔（分钟） */
  gapMinutes?: number
  /** 是否使用了 cache_edits API（vs 降级路径） */
  usedCacheEditsApi?: boolean
  /** cache_deleted_input_tokens 基线值 */
  baselineCacheDeletedTokens?: number
  /** 预估节省的 token 数 */
  tokensSaved?: number
  timestamp: Date
}

/** Session memory 压缩事件（对齐 Claude Code tengu_session_memory_*） */
export type SessionMemoryCompactEvent = {
  type: 'session_memory_compact'
  preCompactTokenCount: number
  postCompactTokenCount: number
  messagesKept: number
  querySource?: QuerySource
  timestamp: Date
}

/** 部分压缩事件 */
export type PartialCompactEvent = {
  type: 'partial_compact'
  direction: 'up_to' | 'from'
  preCompactTokenCount: number
  postCompactTokenCount: number
  messagesSummarized: number
  /** PTL 重试次数 */
  ptlAttempts?: number
  querySource?: QuerySource
  timestamp: Date
}

/** 自动压缩失败事件 */
export type AutoCompactFailedEvent = {
  type: 'auto_compact_failed'
  consecutiveFailures: number
  circuitBreakerOpen: boolean
  error?: string
  querySource?: QuerySource
  timestamp: Date
}

/**
 * 遥测发射器接口。
 * 调用方实现此接口来接收压缩相关的遥测事件。
 */
export type TelemetryEmitter = (event: CompactTelemetryEvent) => void

/**
 * 空操作遥测发射器（默认，不记录任何事件）。
 */
export const noopEmitter: TelemetryEmitter = () => {}
