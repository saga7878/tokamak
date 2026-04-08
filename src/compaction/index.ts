import type { NormalizedMessage } from '../types/message.js'
import type {
  CompactionResult,
  MicroCompactionResult,
  MicrocompactConfig,
  PartialCompactOptions,
  CompactPromptStrategy,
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
  /**
   * 全量压缩子配置。注意：`promptStrategy` 被刻意从这里的类型中排除——
   * 请在协调器顶层的 `promptStrategy` 字段设置（见下方），避免嵌套 `compaction.fullCompact.promptStrategy`
   * 与顶层 `compaction.promptStrategy` 双路径歧义（规格 §3.3 Finding 1）。
   */
  fullCompact?: Omit<FullCompactOptions, 'trigger' | 'promptStrategy'>
  /** 语义去重配置，启用后在全量压缩前对消息进行语义评分 */
  semanticDedup?: SemanticDedupConfig
  /** 启用增量压缩（当存在上次压缩摘要时，优先使用增量更新） */
  enableIncrementalCompact?: boolean
  /**
   * 协调器级默认 compact prompt 策略。适用于所有压缩类型（full / partial / incremental），
   * 除非有 per-call 覆盖。
   *
   * 4 级解析链（最高到最低）：
   *   1. per-call `options.promptStrategy`（通过 `tryPartialCompact` 传入）
   *   2. 本字段（协调器级默认）
   *   3. `adapter.compactPromptStrategy`
   *   4. `claudeCompactPromptStrategy`（硬编码兜底）
   */
  promptStrategy?: CompactPromptStrategy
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
  /**
   * 按 session 隔离的增量压缩状态（修复跨 session 数据泄漏）。
   *
   * summaryAnchorUuid = 上一轮压缩产生的 summary 消息的 uuid（而非最后一条消息）。
   * 之所以锚定 summary 而非末尾，是为了修复和 messagesToKeepCount 的交互问题：
   * 当上一轮保留了末尾 N 条消息时，下一轮若仅从末尾锚点往后 slice，
   * 会把上一轮保留下来的 N 条消息完全丢弃；
   * 改成从 summary 锚点的下一条开始 slice，就同时包含了之前保留的尾部和本轮新消息。
   */
  private sessionState = new Map<string, { previousSummary: string | null; summaryAnchorUuid: string | null }>()

  constructor(config: Partial<CompactionCoordinatorConfig> = {}) {
    const base: CompactionCoordinatorConfig = {
      microCompact: config.microCompact ?? DEFAULT_MICROCOMPACT_CONFIG,
    }
    if (config.sessionMemory !== undefined) base.sessionMemory = config.sessionMemory
    if (config.fullCompact !== undefined) base.fullCompact = config.fullCompact
    if (config.semanticDedup !== undefined) base.semanticDedup = config.semanticDedup
    if (config.enableIncrementalCompact !== undefined) base.enableIncrementalCompact = config.enableIncrementalCompact
    if (config.promptStrategy !== undefined) base.promptStrategy = config.promptStrategy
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
    /** session 标识（用于隔离增量压缩状态） */
    sessionKey = '_default',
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

    // 2.5 增量压缩（基于 summary uuid anchor 定位增量窗口，修复跨 session 泄漏和过期 slice）
    const state = this.sessionState.get(sessionKey)
    if (this.config.enableIncrementalCompact && state?.previousSummary) {
      try {
        // 锚点是上一轮 summary 消息的 uuid；从它的下一条开始才是"上一轮 summary 之后的上下文"，
        // 同时包含上一轮 messagesToKeepCount 保留的尾部 + 本轮新追加的消息
        let newStartIndex = 0
        if (state.summaryAnchorUuid) {
          const anchorIdx = messages.findIndex(m => m.uuid === state.summaryAnchorUuid)
          if (anchorIdx >= 0) newStartIndex = anchorIdx + 1
        }
        const newMessagesSinceLast = messages.slice(newStartIndex)
        if (newMessagesSinceLast.length >= 2) {
          const result = await incrementalCompact(newMessagesSinceLast, adapter, {
            previousSummary: state.previousSummary,
            ...this.config.fullCompact,
            trigger,
            ...(this.config.promptStrategy !== undefined
              ? { promptStrategy: this.config.promptStrategy }
              : {}),
          })
          this.updateSessionState(sessionKey, result.newMessages)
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
    // 条件 spread（而非直接赋值）：FullCompactOptions.promptStrategy 字段的类型是
    // bare `?: CompactPromptStrategy`（没有 `| undefined`），在 exactOptionalPropertyTypes
    // 下，把可能 undefined 的值直接赋进去会是 type error。只在有真实值时才加字段。
    const fullResult = await fullCompact(messages, adapter, {
      ...fullCompactOptions,
      trigger,
      ...(this.config.promptStrategy !== undefined
        ? { promptStrategy: this.config.promptStrategy }
        : {}),
    })
    this.updateSessionState(sessionKey, fullResult.newMessages)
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
    // Per-call 覆盖优先；无则回退到协调器级默认值。
    // 低层 `partialCompact` 随后继续把剩余的回退层级（adapter 默认 → Claude 硬兜底）走完。
    const mergedStrategy = options.promptStrategy ?? this.config.promptStrategy
    const mergedOptions: PartialCompactOptions =
      mergedStrategy !== undefined
        ? { ...options, promptStrategy: mergedStrategy }
        : options
    const result = await partialCompact(messages, adapter, mergedOptions)
    return { type: 'partial', result }
  }

  /**
   * 仅尝试微压缩（不调用 LLM），用于资源受限场景。
   */
  tryMicroCompact(messages: NormalizedMessage[]): MicroCompactionResult {
    return runTimeBasedMicrocompact(messages, this.config.microCompact.timeBased)
  }

  /** 清除指定 session 的增量压缩状态 */
  clearSessionState(sessionKey: string): void {
    this.sessionState.delete(sessionKey)
  }

  private updateSessionState(sessionKey: string, newMessages: NormalizedMessage[]): void {
    // fullCompact 和 incrementalCompact 都产出 [summaryMessage, ...toKeep]，
    // 因此第一条就是 summary；以它的 uuid 作为下一轮增量压缩的锚点
    const first = newMessages[0]
    let summary: string | null = null
    if (first && typeof first.content === 'string') {
      const match = first.content.match(/<context>([\s\S]*)<\/context>/)
      summary = match?.[1]?.trim() ?? null
    }
    this.sessionState.set(sessionKey, {
      previousSummary: summary,
      summaryAnchorUuid: first?.uuid ?? null,
    })
  }
}

// ── 编译期类型锁（规格 §3.3 Finding 1） ─────────────────────────────────────────
//
// 下面这个类型别名是一个编译期断言：若 `CompactionCoordinatorConfig.fullCompact`
// 子配置类型被弱化（有人把 `promptStrategy` 又加回去），`_assertNoPromptStrategyInFullCompactSubConfig`
// 会被 TypeScript 拒绝编译，`pnpm typecheck` 立刻失败。
//
// 这一锁定在 `src/compaction/index.ts` 里（而非测试文件），原因是测试目录不在
// 默认 `tsconfig.json` 的 include 里——把断言放进 src 确保每次 typecheck 都真正检查到它。
//
// 破坏方式：把 Omit 的第二个参数去掉，变成 `Omit<FullCompactOptions, 'trigger'>`。
// 修复后再次 typecheck 即可——这里没有运行时代价，只是一个类型命名。
type _AssertNoPromptStrategyInFullCompactSubConfig =
  'promptStrategy' extends keyof NonNullable<CompactionCoordinatorConfig['fullCompact']>
    ? ['ERROR: CompactionCoordinatorConfig.fullCompact must Omit promptStrategy — see spec §3.3 Finding 1']
    : true
const _promptStrategyOmitLockProof: _AssertNoPromptStrategyInFullCompactSubConfig = true
void _promptStrategyOmitLockProof
