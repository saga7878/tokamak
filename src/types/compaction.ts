import type { NormalizedMessage, CompactBoundaryMessage } from './message.js'

export type CompactionTrigger = 'auto' | 'manual'

/**
 * 方向性压缩方向（来自 Claude Code partialCompactConversation）。
 *   - 'up_to': 摘要 index 之前的消息，保留 index 之后 → 会破坏缓存前缀
 *   - 'from':  摘要 index 之后的消息，保留 index 之前 → 保留缓存前缀
 */
export type PartialCompactionDirection = 'up_to' | 'from'

export type CompactionResult = {
  newMessages: NormalizedMessage[]
  boundaryMarker: CompactBoundaryMessage
  preCompactTokenCount: number
  postCompactTokenCount: number
  trigger: CompactionTrigger
  qualityScore?: CompactionQualityScore
  /** 压缩 API 用量（input / output / cache tokens），仅全量/部分压缩有值 */
  compactionUsage?: CompactionUsage
  /** Post-compact 附件消息（文件/skill 重注入），来自 Claude Code compact.ts:330 */
  attachments?: NormalizedMessage[]
  /** Post-compact hook 结果消息 */
  hookResults?: NormalizedMessage[]
  /**
   * 精确的 post-compact token 数（包含重注入附件后的真实值）。
   * 来自 Claude Code truePostCompactTokenCount。
   * postCompactTokenCount 是压缩摘要本身的大小，
   * truePostCompactTokenCount 是加上附件重注入后的实际大小。
   */
  truePostCompactTokenCount?: number
  /** 用户展示消息（如 "Conversation was compacted..."） */
  userDisplayMessage?: string
}

/** 压缩 API 调用的 token 用量 */
export type CompactionUsage = {
  inputTokens: number
  outputTokens: number
  cacheCreationTokens?: number
  cacheReadTokens?: number
}

/** 微压缩结果（不生成新摘要，只清空旧工具结果内容） */
export type MicroCompactionResult = {
  compacted: boolean
  messages: NormalizedMessage[]
  clearedCount: number
  /**
   * cache_edits API 指令（仅 cache-edit 微压缩路径有值）。
   * 由 ContextWindowManager 在 API 调用时附加到请求参数中。
   * 消息本身不变（保持缓存前缀），服务端通过 cache_edits 删除指定内容。
   */
  pendingCacheEdits?: PendingCacheEdits
}

/**
 * Cache-edit 指令：指示 API 服务端删除指定 tool_result 的缓存内容。
 * 来自 Claude Code cached microcompact path 的 cache_edits API。
 */
export type CacheEditInstruction = {
  type: 'delete'
  /** 要删除的 tool_use ID（对应 tool_result 的 tool_use_id） */
  toolUseId: string
}

/**
 * Cache-edit 待处理信息（来自 Claude Code compactionInfo.pendingCacheEdits）。
 * 包含删除指令和基线值，由 ContextWindowManager 在 API 调用时附加。
 */
export type PendingCacheEdits = {
  trigger: 'auto' | 'manual'
  /** 要删除的 tool_use IDs */
  deletedToolIds: string[]
  /**
   * cache_deleted_input_tokens 的基线值（来自 Claude Code microCompact.ts:373-392）。
   * 用于计算本次 cache-edit 操作的 delta（API 响应的 cache_deleted_input_tokens - baseline）。
   */
  baselineCacheDeletedTokens: number
}

/**
 * Pinned cache edit（来自 Claude Code microCompact.ts:110-117）。
 * 将 cache edit 固定在消息列表中的特定位置，后续 API 调用时重新发送，
 * 确保 cache 前缀命中时之前删除的内容不会"复活"。
 */
export type PinnedCacheEdit = {
  /** edit 固定在的 user message 索引 */
  userMessageIndex: number
  /** 对应的 cache edit 指令 */
  instructions: CacheEditInstruction[]
}

export type SessionMemoryCompactConfig = {
  /** 保留的最少 token 数，不足时向前扩展（来自 Claude Code: 默认 10_000） */
  minTokens: number
  /** 保留的最少含文本消息数（默认 5） */
  minTextBlockMessages: number
  /** 保留的最多 token 数，超过则停止向前扩展（默认 40_000） */
  maxTokens: number
}

export type MicrocompactConfig = {
  timeBased: {
    enabled: boolean
    /** 距上次 assistant 消息超过此分钟数才触发（默认 60） */
    gapThresholdMinutes: number
    /** 保留最近 N 条可压缩工具结果（默认 5） */
    keepRecent: number
  }
  cacheEdit: {
    enabled: boolean
    /** 可压缩工具结果数超过此阈值才触发（默认 10） */
    triggerThreshold: number
    keepRecent: number
  }
}

export type CompactionQualityScore = {
  /** 综合评分 0-1 */
  overall: number
  /** 用户原始意图保留度 */
  intentPreservation: number
  /** 技术细节（文件名、函数签名、错误信息）保留度 */
  technicalDetailsRetention: number
  /** 任务连贯性评分 */
  taskContinuityScore: number
  /** 检测到可能丢失的关键信息描述 */
  criticalInfoMissing: string[]
}

export const DEFAULT_SESSION_MEMORY_CONFIG: SessionMemoryCompactConfig = {
  minTokens: 10_000,
  minTextBlockMessages: 5,
  maxTokens: 40_000,
}

/**
 * 查询来源标识（来自 Claude Code QuerySource）。
 * 用于区分主查询、agent 子查询、压缩子查询等。
 */
export type QuerySource =
  | 'human'
  | 'compact'
  | 'session_memory'
  | 'tool'
  | `agent:${string}`
  | string

/**
 * 压缩诊断元数据（来自 Claude Code compact.ts:317-323）。
 * 用于检测循环压缩、优化压缩决策、遥测分析。
 */
export type RecompactionInfo = {
  /** 是否在同一查询链中已触发过压缩（循环检测） */
  isRecompactionInChain: boolean
  /** 自上次压缩以来经过的 API 轮次数 */
  turnsSincePreviousCompact: number
  /** 上次压缩所在的轮次 ID（用于遥测去重） */
  previousCompactTurnId?: string
  /** 触发压缩的 token 阈值 */
  autoCompactThreshold: number
  /** 查询来源标识（来自 Claude Code QuerySource） */
  querySource?: QuerySource
  /** 压缩结果是否预计会导致下一轮再次触发压缩 */
  willRetriggerNextTurn?: boolean
}

/** 部分压缩选项 */
export type PartialCompactOptions = {
  /** 压缩方向 */
  direction: PartialCompactionDirection
  /**
   * 分割消息的 index：
   *   - direction='up_to': 摘要 [0, pivotIndex)，保留 [pivotIndex, end)
   *   - direction='from':  保留 [0, pivotIndex]，摘要 (pivotIndex, end)
   */
  pivotIndex: number
  trigger?: CompactionTrigger
  customInstructions?: string
  model?: string
  /**
   * 可选的 compact prompt 策略覆盖（per-call）。在 4 级解析链中优先级最高：
   * `per-call` → `coordinator config` → `adapter default` → `Claude fallback`。
   */
  promptStrategy?: CompactPromptStrategy
}

export const DEFAULT_MICROCOMPACT_CONFIG: MicrocompactConfig = {
  timeBased: {
    enabled: true,
    gapThresholdMinutes: 60,
    keepRecent: 5,
  },
  cacheEdit: {
    enabled: true,
    triggerThreshold: 10,
    keepRecent: 5,
  },
}

// ── Compact prompt strategy (pluggable prompt builders) ────────────────────────

/**
 * Options passed to a compact prompt strategy when building full or partial prompts.
 * `dedupAnnotation` is pre-rendered by the caller via `buildDedupAnnotation()`;
 * strategies decide how to embed it into their specific format.
 */
export interface CompactPromptOptions {
  customInstructions?: string | undefined
  dedupAnnotation?: string | undefined
}

/** Options for incremental compact prompts — adds the previous summary to merge into. */
export interface IncrementalCompactPromptOptions extends CompactPromptOptions {
  /** 上一轮压缩产出的原始摘要文本，非空字符串 */
  previousSummary: string
}

/**
 * A pluggable compact prompt strategy. Built-in implementations:
 *   - `claudeCompactPromptStrategy` — byte-equal wrapper over the legacy Claude prompt
 *   - `openaiCompactPromptStrategy` — Markdown-scaffolded variant for GPT-family models
 *
 * External callers may implement this interface to customize prompt construction
 * without forking the library. The strategy is selected via a 4-level resolution
 * chain: per-call options → coordinator config → adapter default → Claude fallback.
 *
 * `name` is used only for telemetry / debugging; it does not drive routing.
 */
export interface CompactPromptStrategy {
  readonly name: string
  /** 构建全量压缩 prompt——用于完整对话历史的压缩 */
  buildFull(opts: CompactPromptOptions): string
  /** 构建部分压缩 prompt——用于定向压缩（只摘要对话的一段） */
  buildPartial(opts: CompactPromptOptions): string
  /** 构建增量压缩 prompt——用于把新内容合并进已有的上一轮摘要 */
  buildIncremental(opts: IncrementalCompactPromptOptions): string
}
