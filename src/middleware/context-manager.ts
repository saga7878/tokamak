import type { NormalizedMessage } from '../types/message.js'
import type { TokenUsageSnapshot, ContextWindowThresholds } from '../types/context.js'
import type { CacheBreakEvent } from '../types/cache.js'
import type { BaseLLMAdapter } from '../types/adapter.js'
import type { MicrocompactConfig, PartialCompactionDirection, RecompactionInfo, QuerySource, PendingCacheEdits } from '../types/compaction.js'
import type { CompactionCoordinatorConfig } from '../compaction/index.js'
import type {
  PostCompactAttachmentConfig,
  FileAttachment,
} from '../compaction/post-compact-attachments.js'
import { injectPostCompactAttachments, DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG } from '../compaction/post-compact-attachments.js'
import { PostCompactCleanupChain } from '../compaction/post-compact-cleanup.js'
import { CompactHookManager } from '../compaction/compact-hooks.js'
import { DEFAULT_MICROCOMPACT_CONFIG } from '../types/compaction.js'
import { TokenCounter } from '../token/counter.js'
import { CachePartitionManager } from '../cache/partition-manager.js'
import { CacheBreakDetector, hashPromptState } from '../cache/breakpoint-detector.js'
import { CompactionCoordinator } from '../compaction/index.js'
import { runTimeBasedMicrocompact } from '../compaction/micro/time-based.js'
import { createUUID } from '../utils/message-helpers.js'
import type { TelemetryEmitter } from '../telemetry/events.js'
import { noopEmitter } from '../telemetry/events.js'
import { runCacheEditMicrocompact } from '../compaction/micro/cache-edit.js'
import { CompactionSessionRegistry } from './compaction-session.js'
import { ThresholdCalculator } from './threshold-calculator.js'
import type { TokenWarningState } from './threshold-calculator.js'

/** 连续压缩失败超过此次数后停止重试（熔断器，来自 Claude Code MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES） */
const MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3

export type ContextManagerConfig = {
  adapter: BaseLLMAdapter
  model: string
  autoCompact: boolean
  microCompact: MicrocompactConfig
  compaction: Omit<CompactionCoordinatorConfig, 'microCompact'>
  /** 压缩触发缓冲（默认 13_000，来自 Claude Code AUTOCOMPACT_BUFFER_TOKENS） */
  bufferTokens?: number | undefined
  /** 缓存命中率下降时的回调 */
  onCacheBreak?: ((event: CacheBreakEvent) => void) | undefined
  /** 压缩完成时的回调 */
  onCompact?: ((preTokens: number, postTokens: number, type: string) => void) | undefined
  /** Post-compact 附件配置 */
  postCompactAttachments?: PostCompactAttachmentConfig | undefined
  /**
   * 获取压缩后需要重注入的文件列表。
   * 由调用方实现（如从文件系统读取最近修改的文件）。
   * 返回空数组或不提供则跳过文件重注入。
   */
  getPostCompactFiles?: (() => Promise<FileAttachment[]> | FileAttachment[]) | undefined
  /** 遥测事件发射器。提供后可接收 full_compact / micro_compact / auto_compact_failed 等事件。 */
  telemetry?: TelemetryEmitter | undefined
  /**
   * 熔断器：连续压缩失败超过此次数后本会话停止自动压缩（默认 3，来自 Claude Code）。
   * 防止上下文不可恢复地超限时反复发起无效 API 调用。
   */
  maxConsecutiveCompactionFailures?: number | undefined
}

export type PrepareMessagesOptions = {
  sessionKey: string
  systemPrompt?: string | undefined
  tools?: unknown[] | undefined
  lastApiResponseTokens?: number | undefined
  /**
   * 跳过自动压缩（递归保护用）。
   * 对应 Claude Code shouldAutoCompact() 中的 querySource 检查：
   * 当 querySource === 'compact' | 'session_memory' 时返回 false，防止压缩过程递归触发。
   */
  skipAutoCompact?: boolean | undefined
  /**
   * 查询来源标识（来自 Claude Code QuerySource）。
   * 用于 recompaction info 诊断和遥测。
   */
  querySource?: QuerySource | undefined
}

export type PreparedContext = {
  messages: NormalizedMessage[]
  estimatedTokens: number
  wasCompacted: boolean
  compactionType?: 'micro' | 'session_memory' | 'full' | undefined
  /**
   * Cache-edit 微压缩生成的删除指令。
   * 调用方应将此附加到 API 调用参数中（如 Anthropic 的 cache_edits 字段）。
   * 仅当使用支持 cache editing 的适配器时有值。
   */
  pendingCacheEdits?: PendingCacheEdits
  /** 压缩诊断信息（仅当发生了 session-memory 或 full 压缩时有值） */
  recompactionInfo?: RecompactionInfo
}

export { TokenWarningState }

/**
 * Context Window Manager — 主中间件类。
 *
 * 在每次 API 调用前调用 prepareMessages()，自动处理：
 *   1. Token 估算
 *   2. 自动压缩（时间微压缩 → session-memory → 全量）
 *   3. 三层 cache 断点注入
 *   4. 缓存命中率 Phase 1 记录
 *
 * 在每次 API 响应后调用 afterApiCall()：
 *   5. 缓存命中率 Phase 2 检测
 *   6. Token 用量更新
 */
export class ContextWindowManager {
  private adapter: BaseLLMAdapter
  private config: ContextManagerConfig
  private tokenCounter: TokenCounter
  private cacheManager: CachePartitionManager
  private breakDetector: CacheBreakDetector
  private compactor: CompactionCoordinator
  private sessions = new CompactionSessionRegistry()
  private thresholdCalc: ThresholdCalculator
  private emit: TelemetryEmitter
  /**
   * 并发保护：同 session 的压缩必须串行化。
   * Map value 是当前 session 正在运行的压缩 promise；后续调用会 await 它再进入自己的临界区，
   * 避免「第二次调用直接绕过压缩返回超限 prompt」的竞态。
   */
  private compactionChains = new Map<string, Promise<void>>()
  /** Post-compact 清理链 */
  readonly cleanup = new PostCompactCleanupChain()
  /** 压缩 Hooks 管理器 */
  readonly hooks = new CompactHookManager()

  constructor(config: ContextManagerConfig) {
    this.adapter = config.adapter
    this.config = config
    this.emit = config.telemetry ?? noopEmitter
    this.tokenCounter = new TokenCounter(config.adapter)
    this.cacheManager = new CachePartitionManager()
    this.breakDetector = new CacheBreakDetector()
    this.compactor = new CompactionCoordinator({
      microCompact: config.microCompact ?? DEFAULT_MICROCOMPACT_CONFIG,
      ...config.compaction,
    })
    this.thresholdCalc = new ThresholdCalculator({
      adapter: config.adapter,
      model: config.model,
      bufferTokens: config.bufferTokens,
    })
  }

  // ── 主要接口 ──────────────────────────────────────────────────────────────

  async prepareMessages(
    messages: NormalizedMessage[],
    options: PrepareMessagesOptions,
  ): Promise<PreparedContext> {
    const { sessionKey, systemPrompt = '', tools = [] } = options
    const maxFailures =
      this.config.maxConsecutiveCompactionFailures ?? MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES

    let wasCompacted = false
    let compactionType: PreparedContext['compactionType']
    let pendingCacheEdits: PendingCacheEdits | undefined
    let recompactionInfo: RecompactionInfo | undefined

    // Step 1a — 时间微压缩（缓存已冷时直接修改消息）
    const microResult = runTimeBasedMicrocompact(
      messages,
      this.config.microCompact?.timeBased ?? DEFAULT_MICROCOMPACT_CONFIG.timeBased,
    )
    if (microResult.compacted) {
      messages = microResult.messages
      wasCompacted = true
      compactionType = 'micro'
      this.breakDetector.notifyCacheDeletion(sessionKey)
      this.emit({
        type: 'micro_compact',
        variant: 'time_based',
        toolsCleared: microResult.clearedCount,
        timestamp: new Date(),
      })
    }

    // Step 1b — Cache-edit 微压缩（缓存仍热时通过 API 侧删除）
    if (!microResult.compacted) {
      const ceResult = runCacheEditMicrocompact(
        messages,
        this.adapter,
        this.config.microCompact?.cacheEdit ?? DEFAULT_MICROCOMPACT_CONFIG.cacheEdit,
      )
      if (ceResult.compacted) {
        messages = ceResult.messages
        wasCompacted = true
        compactionType = 'micro'
        pendingCacheEdits = ceResult.pendingCacheEdits
        if (!ceResult.pendingCacheEdits) {
          this.breakDetector.notifyCacheDeletion(sessionKey)
        }
        this.emit({
          type: 'micro_compact',
          variant: 'cache_edit',
          toolsCleared: ceResult.clearedCount,
          usedCacheEditsApi: !!ceResult.pendingCacheEdits,
          timestamp: new Date(),
        })
      }
    }

    // Step 2 — Token 阈值检查 → session-memory / 全量压缩
    let estimatedTokens = this.tokenCounter.countWithEstimation(
      messages,
      options.lastApiResponseTokens,
    )

    if (this.config.autoCompact && !options.skipAutoCompact) {
      const thresholds = this.getThresholds()
      const failures = this.sessions.getConsecutiveFailures(sessionKey)
      const circuitOpen = failures >= maxFailures

      if (!circuitOpen && estimatedTokens >= thresholds.autoCompactThreshold) {
        // 按 session 串行：必须等待上一轮同 session 的压缩完成后再进入自己的临界区。
        // 旧实现用 Set 作为 lock，第二个并发调用会直接跳过压缩并返回超限 prompt。
        const previousChain = this.compactionChains.get(sessionKey)

        const runCritical = async (): Promise<void> => {
          if (previousChain) {
            // 前一轮失败不应阻塞本轮；失败已经在里面记账了
            await previousChain.catch(() => {})
          }

          // 等待期间熔断器可能被其它 call 触发，需要重新检查
          if (this.sessions.getConsecutiveFailures(sessionKey) >= maxFailures) return

          const hookCtx = {
            trigger: 'auto' as const,
            messageCount: messages.length,
            sessionKey,
          }

          try {
            const preResult = await this.hooks.runPreHooks(messages, hookCtx)
            if (preResult.cancelled) return

            const result = await this.compactor.tryCompact(
              preResult.messages, this.adapter, 'auto', true, sessionKey,
            )

            if (result.type !== 'none' && result.type !== 'micro') {
              const compResult = result.result
              messages = compResult.newMessages
              estimatedTokens = compResult.postCompactTokenCount
              wasCompacted = true
              compactionType = result.type as PreparedContext['compactionType']
              this.breakDetector.notifyCompaction(sessionKey)
              this.sessions.resetFailures(sessionKey)

              const turns = this.sessions.getTurnsSinceCompact(sessionKey)
              const willRetrigger =
                compResult.postCompactTokenCount >= thresholds.autoCompactThreshold
              const prevTurnId = this.sessions.getLastCompactTurnId(sessionKey)
              recompactionInfo = {
                isRecompactionInChain: turns === 0,
                turnsSincePreviousCompact: turns,
                ...(prevTurnId !== undefined ? { previousCompactTurnId: prevTurnId } : {}),
                autoCompactThreshold: thresholds.autoCompactThreshold,
                ...(options.querySource !== undefined ? { querySource: options.querySource } : {}),
                willRetriggerNextTurn: willRetrigger,
              }

              this.sessions.recordCompaction(sessionKey, createUUID())

              this.config.onCompact?.(
                compResult.preCompactTokenCount,
                compResult.postCompactTokenCount,
                result.type,
              )

              if (result.type === 'full') {
                this.emit({
                  type: 'full_compact',
                  isAutoCompact: true,
                  preCompactTokenCount: compResult.preCompactTokenCount,
                  postCompactTokenCount: compResult.postCompactTokenCount,
                  messagesSummarized: preResult.messages.length,
                  ...(compResult.compactionUsage ? { compactionUsage: compResult.compactionUsage } : {}),
                  recompactionInfo,
                  ...(options.querySource ? { querySource: options.querySource } : {}),
                  timestamp: new Date(),
                })
              } else if (result.type === 'session_memory') {
                this.emit({
                  type: 'session_memory_compact',
                  preCompactTokenCount: compResult.preCompactTokenCount,
                  postCompactTokenCount: compResult.postCompactTokenCount,
                  messagesKept: compResult.newMessages.length,
                  ...(options.querySource ? { querySource: options.querySource } : {}),
                  timestamp: new Date(),
                })
              }

              await this.cleanup.run({
                compactionType: result.type,
                isMainThread: !options.skipAutoCompact,
                sessionKey,
              })

              messages = await this.hooks.runPostHooks(
                messages, compResult, hookCtx,
              )

              if (this.config.getPostCompactFiles) {
                const files = await this.config.getPostCompactFiles()
                if (files.length > 0) {
                  messages = injectPostCompactAttachments(
                    messages,
                    files,
                    this.config.postCompactAttachments ?? DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG,
                  )
                }
              }
            }
          } catch (err) {
            const newCount = this.sessions.recordFailure(sessionKey)
            this.emit({
              type: 'auto_compact_failed',
              consecutiveFailures: newCount,
              circuitBreakerOpen: newCount >= maxFailures,
              error: err instanceof Error ? err.message : String(err),
              timestamp: new Date(),
            })
          }
        }

        const chain = runCritical()
        this.compactionChains.set(sessionKey, chain)
        try {
          await chain
        } finally {
          // 只在自己仍是链尾时清理，避免后续调用已经挂上去的新 chain 被误删
          if (this.compactionChains.get(sessionKey) === chain) {
            this.compactionChains.delete(sessionKey)
          }
        }

        estimatedTokens = this.tokenCounter.estimate(messages)
      }
    }

    // Step 3 — 注入 session cache 断点
    const messagesWithCache = this.cacheManager.addSessionCacheBreakpoints(
      messages,
      this.adapter,
    )

    // Step 4 — 记录 prompt 状态（缓存 break 检测 Phase 1）
    const { systemHash, toolsHash } = hashPromptState(systemPrompt, tools)
    this.breakDetector.recordPromptState(sessionKey, systemHash, toolsHash)

    return {
      messages: messagesWithCache,
      estimatedTokens,
      wasCompacted,
      ...(wasCompacted && compactionType !== undefined ? { compactionType } : {}),
      ...(pendingCacheEdits ? { pendingCacheEdits } : {}),
      ...(recompactionInfo ? { recompactionInfo } : {}),
    }
  }

  /** API 调用后处理 */
  afterApiCall(sessionKey: string, usage: TokenUsageSnapshot): void {
    this.sessions.incrementTurns(sessionKey)

    const event = this.breakDetector.checkForBreak(
      sessionKey,
      usage.cacheReadTokens,
      usage.cacheCreationTokens,
    )
    if (event) {
      this.config.onCacheBreak?.(event)
    }
  }

  // ── 查询接口 ──────────────────────────────────────────────────────────────

  getWarningState(estimatedTokens: number): TokenWarningState {
    return this.thresholdCalc.getWarningState(estimatedTokens)
  }

  getThresholds(): ContextWindowThresholds & { effectiveWindow: number } {
    return this.thresholdCalc.getThresholds()
  }

  /** 快速 token 估算（同步） */
  estimate(messages: NormalizedMessage[]): number {
    return this.tokenCounter.estimate(messages)
  }

  /** 精确 token 计数（异步，可能调用 API） */
  async count(messages: NormalizedMessage[], tools?: unknown[]): Promise<number> {
    const result = await this.tokenCounter.count(messages, tools)
    return result.tokens
  }

  /** 手动触发压缩（不检查阈值） */
  async compact(
    messages: NormalizedMessage[],
    sessionKey: string,
  ): Promise<NormalizedMessage[]> {
    // 透传 sessionKey 到 coordinator，防止手动压缩跨 session 污染增量状态
    const result = await this.compactor.tryCompact(
      messages,
      this.adapter,
      'manual',
      false,
      sessionKey,
    )

    if (result.type === 'none') return messages
    if (result.type === 'micro') return result.result.messages

    const compResult = result.result
    this.breakDetector.notifyCompaction(sessionKey)
    this.config.onCompact?.(
      compResult.preCompactTokenCount,
      compResult.postCompactTokenCount,
      result.type,
    )
    return compResult.newMessages
  }

  /** 获取缓存检测状态（调试用） */
  getCacheState(sessionKey: string) {
    return this.breakDetector.getState(sessionKey)
  }

  /** 清理会话状态（包括 coordinator 增量压缩状态和任何残留串行化链） */
  clearSession(sessionKey: string): void {
    this.breakDetector.clearSession(sessionKey)
    this.sessions.clearSession(sessionKey)
    // 清理 coordinator 的增量压缩状态，防止 sessionKey 复用时带着过期摘要
    this.compactor.clearSessionState(sessionKey)
    // 丢弃残留的串行化链（无法 cancel 已经在飞的压缩，但后续 call 不会再 await 它）
    this.compactionChains.delete(sessionKey)
  }

  /** 获取当前熔断器状态 */
  getConsecutiveFailures(sessionKey: string): number {
    return this.sessions.getConsecutiveFailures(sessionKey)
  }

  /** 部分压缩 */
  async partialCompact(
    messages: NormalizedMessage[],
    sessionKey: string,
    direction: PartialCompactionDirection,
    pivotIndex: number,
  ): Promise<NormalizedMessage[]> {
    const result = await this.compactor.tryPartialCompact(
      messages,
      this.adapter,
      { direction, pivotIndex, trigger: 'manual' },
    )

    if (result.type !== 'partial') return messages

    this.breakDetector.notifyCompaction(sessionKey)
    this.config.onCompact?.(
      result.result.preCompactTokenCount,
      result.result.postCompactTokenCount,
      `partial_${direction}`,
    )
    return result.result.newMessages
  }
}
