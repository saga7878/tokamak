import type { NormalizedMessage } from '../types/message.js'
import type {
  CompactionResult,
  MicroCompactionResult,
  MicrocompactConfig,
  PartialCompactOptions,
} from '../types/compaction.js'
import type { BaseLLMAdapter } from '../types/adapter.js'
import type { SessionMemoryCompactOptions } from './session-memory/compactor.js'
import type { SemanticDedupConfig } from '../semantic/dedup-scorer.js'
import { DEFAULT_MICROCOMPACT_CONFIG } from '../types/compaction.js'
import { runTimeBasedMicrocompact } from './micro/time-based.js'
import { compactWithSessionMemory } from './session-memory/compactor.js'
import { fullCompact, partialCompact } from './full/compactor.js'
import type { FullCompactOptions } from './full/compactor.js'
import { SemanticDedupScorer } from '../semantic/dedup-scorer.js'
import { incrementalCompact } from './full/incremental-compactor.js'

export type CompactionCoordinatorConfig = {
  microCompact: MicrocompactConfig
  /** 提供 sessionMemory 选项时优先使用会话记忆压缩 */
  sessionMemory?: Omit<SessionMemoryCompactOptions, 'trigger'>
  fullCompact?: Omit<FullCompactOptions, 'trigger'>
  /** 语义去重配置，启用后在全量压缩前对消息进行语义评分 */
  semanticDedup?: SemanticDedupConfig
  /** 启用增量压缩（当存在上次压缩摘要时，优先使用增量更新） */
  enableIncrementalCompact?: boolean
}

export type CompactionCoordinatorResult =
  | { type: 'micro'; result: MicroCompactionResult }
  | { type: 'session_memory'; result: CompactionResult }
  | { type: 'full'; result: CompactionResult }
  | { type: 'partial'; result: CompactionResult }
  | { type: 'none' }

/**
 * 压缩策略协调器。
 *
 * 优先级（完全复现 Claude Code autoCompactIfNeeded 逻辑）：
 *   1. 时间微压缩（最轻量，优先尝试，不调用 LLM）
 *   2. 会话记忆压缩（有 sessionMemory 时，不调用额外 LLM，成本低）
 *   3. 全量压缩（终极回退，调用 LLM 生成摘要）
 */
export class CompactionCoordinator {
  private config: CompactionCoordinatorConfig
  private previousSummary: string | null = null
  private lastCompactMessageCount = 0

  constructor(config: Partial<CompactionCoordinatorConfig> = {}) {
    const base: CompactionCoordinatorConfig = {
      microCompact: config.microCompact ?? DEFAULT_MICROCOMPACT_CONFIG,
    }
    if (config.sessionMemory !== undefined) base.sessionMemory = config.sessionMemory
    if (config.fullCompact !== undefined) base.fullCompact = config.fullCompact
    if (config.semanticDedup !== undefined) base.semanticDedup = config.semanticDedup
    if (config.enableIncrementalCompact !== undefined) base.enableIncrementalCompact = config.enableIncrementalCompact
    this.config = base
  }

  /**
   * 尝试对消息列表执行压缩。
   * @param trigger 触发方式（'auto' = 自动触发，'manual' = 用户手动）
   */
  async tryCompact(
    messages: NormalizedMessage[],
    adapter: BaseLLMAdapter,
    trigger: 'auto' | 'manual' = 'auto',
    /** 跳过微压缩（当调用方已经尝试过微压缩时使用，避免重复执行） */
    skipMicro = false,
  ): Promise<CompactionCoordinatorResult> {
    // 1. 时间微压缩（可跳过）
    if (!skipMicro) {
      const microResult = runTimeBasedMicrocompact(
        messages,
        this.config.microCompact.timeBased,
      )
      if (microResult.compacted) {
        return { type: 'micro', result: microResult }
      }
    }

    // 2. 会话记忆压缩
    if (this.config.sessionMemory) {
      const smResult = compactWithSessionMemory(messages, {
        ...this.config.sessionMemory,
        trigger,
      })
      if (smResult) {
        return { type: 'session_memory', result: smResult }
      }
    }

    // 2.5 Incremental compact (if previous summary available)
    if (this.config.enableIncrementalCompact && this.previousSummary) {
      try {
        const newMessagesSinceLast = messages.slice(this.lastCompactMessageCount)
        if (newMessagesSinceLast.length >= 2) {
          const result = await incrementalCompact(newMessagesSinceLast, adapter, {
            previousSummary: this.previousSummary,
            ...this.config.fullCompact,
            trigger,
          })
          this.previousSummary = this.extractSummaryText(result.newMessages)
          this.lastCompactMessageCount = result.newMessages.length
          return { type: 'full', result }
        }
      } catch {
        // Fall through to full compact
      }
    }

    // 3. 全量压缩（可选：先进行语义去重评分）
    const fullCompactOptions: Omit<FullCompactOptions, 'trigger'> = { ...this.config.fullCompact }
    if (this.config.semanticDedup && typeof adapter.embedText === 'function') {
      const scorer = new SemanticDedupScorer(this.config.semanticDedup)
      const embedder = (text: string) => adapter.embedText!(text)
      fullCompactOptions.dedupScores = await scorer.scoreMessages(messages, embedder)
    }
    const fullResult = await fullCompact(messages, adapter, { ...fullCompactOptions, trigger })
    this.previousSummary = this.extractSummaryText(fullResult.newMessages)
    this.lastCompactMessageCount = fullResult.newMessages.length
    return { type: 'full', result: fullResult }
  }

  /**
   * 部分压缩：只压缩指定方向的消息段。
   *
   * 来自 Claude Code partialCompactConversation()：
   *   - direction='up_to': 摘要前段，保留后段 → 破坏缓存前缀
   *   - direction='from':  保留前段，摘要后段 → 保留缓存前缀
   */
  async tryPartialCompact(
    messages: NormalizedMessage[],
    adapter: BaseLLMAdapter,
    options: PartialCompactOptions,
  ): Promise<CompactionCoordinatorResult> {
    const result = await partialCompact(messages, adapter, options)
    return { type: 'partial', result }
  }

  /**
   * 仅尝试微压缩（不调用 LLM），用于资源受限场景。
   */
  tryMicroCompact(messages: NormalizedMessage[]): MicroCompactionResult {
    return runTimeBasedMicrocompact(messages, this.config.microCompact.timeBased)
  }

  private extractSummaryText(messages: NormalizedMessage[]): string | null {
    const first = messages[0]
    if (!first || typeof first.content !== 'string') return null
    const match = first.content.match(/<context>([\s\S]*)<\/context>/)
    return match?.[1]?.trim() ?? null
  }
}
