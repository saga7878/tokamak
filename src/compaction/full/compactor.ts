import type { NormalizedMessage } from '../../types/message.js'
import type {
  CompactionResult,
  PartialCompactOptions,
  CompactPromptStrategy,
} from '../../types/compaction.js'
import type { BaseLLMAdapter } from '../../types/adapter.js'
import type { MessageImportanceScore } from '../../semantic/dedup-scorer.js'
import { estimateMessagesTokens, estimateMessageTokens } from '../../token/estimator.js'
import {
  stripImages,
  createCompactBoundaryMessage,
  createUUID,
} from '../../utils/message-helpers.js'
import { groupMessagesByApiRound, flattenApiRounds } from '../../utils/grouping.js'
import { buildDedupAnnotation } from './prompt-builder.js'
import { formatCompactSummary, wrapSummaryAsContext } from './summary-formatter.js'
import { claudeCompactPromptStrategy } from './prompt-strategy.js'

/** 来自 Claude Code compact.ts:131 — MAX_COMPACT_STREAMING_RETRIES = 2 */
const MAX_COMPACT_STREAMING_RETRIES = 2
const MAX_COMPACT_OUTPUT_TOKENS = 20_000
/**
 * 合成的重试标记消息内容，标识该消息是 PTL 重试时补插的占位 user 消息，
 * 防止 truncateForPTLRetry 在多次重试时把上次插入的标记当成一个 API round。
 */
const PTL_RETRY_MARKER = '[earlier conversation truncated for compaction retry]'

export type FullCompactOptions = {
  trigger?: 'auto' | 'manual'
  customInstructions?: string
  /** 压缩后额外保留的最后 N 条消息（不参与摘要，直接拼到摘要之后） */
  messagesToKeepCount?: number
  model?: string
  /** 语义去重评分结果，用于引导 LLM 对冗余消息进行更积极的压缩 */
  dedupScores?: MessageImportanceScore[]
  /**
   * 可选的 compact prompt 策略覆盖（per-call）。在 4 级解析链中优先级最高：
   * `per-call` → `coordinator config` → `adapter default` → `Claude fallback`。
   */
  promptStrategy?: CompactPromptStrategy | undefined
}

/**
 * 全量压缩：调用 LLM 生成摘要，替换对话历史。
 *
 * 特性（来自 Claude Code）：
 *   - 压缩前去除图片（减少 prompt token）
 *   - PTL 重试：若 prompt_too_long，截断最旧的 API 轮次后重试（最多 3 次）
 *   - 摘要包装为 user 消息上下文，后跟最近保留消息
 */
export async function fullCompact(
  messages: NormalizedMessage[],
  adapter: BaseLLMAdapter,
  options: FullCompactOptions = {},
): Promise<CompactionResult> {
  const trigger = options.trigger ?? 'auto'

  // 尽早解析策略——misconfigured strategy 应该在任何压缩工作开始前就失败
  const strategy: CompactPromptStrategy =
    options.promptStrategy
    ?? adapter.compactPromptStrategyFor(options.model)
    ?? claudeCompactPromptStrategy

  const preCompactTokenCount = estimateMessagesTokens(messages)

  // 保留最近 messagesToKeepCount 条消息不参与摘要（可选）
  const keepCount = options.messagesToKeepCount ?? 0
  const toSummarize = keepCount > 0 ? messages.slice(0, -keepCount) : messages
  const toKeep = keepCount > 0 ? messages.slice(-keepCount) : []

  // buildDedupAnnotation 在没有冗余消息时返回空字符串；把 '' 收拢为 undefined，
  // 避免把空注释塞给策略。
  const dedupAnnotation =
    options.dedupScores && options.dedupScores.length > 0
      ? buildDedupAnnotation(options.dedupScores, messages) || undefined
      : undefined

  const prompt = strategy.buildFull({
    customInstructions: options.customInstructions,
    dedupAnnotation,
  })

  // PTL 重试：最多 MAX_COMPACT_STREAMING_RETRIES 次，按 token gap 截断足够多的旧轮次后重试
  let messagesForSummary = stripImages(toSummarize)
  let summary: string | null = null
  let attempts = 0

  while (attempts <= MAX_COMPACT_STREAMING_RETRIES) {
    try {
      const summaryOpts: import('../../types/adapter.js').GenerateSummaryOptions =
        options.model !== undefined
          ? { maxOutputTokens: MAX_COMPACT_OUTPUT_TOKENS, model: options.model }
          : { maxOutputTokens: MAX_COMPACT_OUTPUT_TOKENS }
      const rawSummary = await adapter.generateCompactSummary(
        messagesForSummary,
        prompt,
        summaryOpts,
      )
      summary = formatCompactSummary(rawSummary)
      break
    } catch (err) {
      if (!isPromptTooLong(err) || attempts >= MAX_COMPACT_STREAMING_RETRIES) {
        throw err
      }
      // 解析超量 token 数，一次截断足够多的旧 API round，而非逐一截断
      const tokenGap = parsePromptTooLongTokenGap(err)
      const truncated = truncateForPTLRetry(messagesForSummary, tokenGap)
      if (!truncated) throw new Error('Cannot compact: conversation too short to truncate further')
      messagesForSummary = truncated
      attempts++
    }
  }

  if (!summary) throw new Error('Failed to generate compact summary')

  // 构建压缩后的消息列表：摘要上下文 + 保留消息
  const summaryMessage: NormalizedMessage = {
    uuid: createUUID(),
    role: 'user',
    content: wrapSummaryAsContext(summary),
    timestamp: new Date(),
  }

  const newMessages: NormalizedMessage[] = [summaryMessage, ...toKeep]
  const postCompactTokenCount = estimateMessagesTokens(newMessages)

  return {
    newMessages,
    boundaryMarker: createCompactBoundaryMessage({ trigger, preCompactTokenCount }),
    preCompactTokenCount,
    postCompactTokenCount,
    trigger,
  }
}

/**
 * 部分压缩：只压缩消息列表的一段，保留另一段原样。
 *
 * 来自 Claude Code partialCompactConversation()：
 *   - direction='up_to': 摘要 [0, pivotIndex)，保留 [pivotIndex, end)
 *     → 破坏缓存前缀（摘要替换了前缀位置的消息）
 *   - direction='from':  保留 [0, pivotIndex]，摘要 (pivotIndex, end)
 *     → 保留缓存前缀（前段消息未动）
 *
 * 同样支持 PTL 重试。
 */
export async function partialCompact(
  messages: NormalizedMessage[],
  adapter: BaseLLMAdapter,
  options: PartialCompactOptions,
): Promise<CompactionResult> {
  const { direction, pivotIndex, trigger = 'auto' } = options

  // 尽早解析策略——misconfigured strategy 应该在 toSummarize.length === 0
  // 的 no-op 早退分支之前就失败，避免在空输入时静默吞掉配置错误。
  const strategy: CompactPromptStrategy =
    options.promptStrategy
    ?? adapter.compactPromptStrategyFor(options.model)
    ?? claudeCompactPromptStrategy

  const preCompactTokenCount = estimateMessagesTokens(messages)

  let toSummarize: NormalizedMessage[]
  let toKeep: NormalizedMessage[]

  if (direction === 'up_to') {
    toSummarize = messages.slice(0, pivotIndex)
    toKeep = messages.slice(pivotIndex)
  } else {
    toKeep = messages.slice(0, pivotIndex + 1)
    toSummarize = messages.slice(pivotIndex + 1)
  }

  if (toSummarize.length === 0) {
    return {
      newMessages: messages,
      boundaryMarker: createCompactBoundaryMessage({ trigger, preCompactTokenCount }),
      preCompactTokenCount,
      postCompactTokenCount: preCompactTokenCount,
      trigger,
    }
  }

  // 注意：partialCompact 不传 dedupAnnotation——PartialCompactOptions 没有 dedupScores 字段，
  // 局部定向压缩不走语义去重流程，无需引导 LLM 对冗余消息进行差异化权重处理。
  const prompt = strategy.buildPartial({
    customInstructions: options.customInstructions,
  })

  let messagesForSummary = stripImages(toSummarize)
  let summary: string | null = null
  let attempts = 0

  while (attempts <= MAX_COMPACT_STREAMING_RETRIES) {
    try {
      const summaryOpts: import('../../types/adapter.js').GenerateSummaryOptions =
        options.model !== undefined
          ? { maxOutputTokens: MAX_COMPACT_OUTPUT_TOKENS, model: options.model }
          : { maxOutputTokens: MAX_COMPACT_OUTPUT_TOKENS }
      const rawSummary = await adapter.generateCompactSummary(
        messagesForSummary,
        prompt,
        summaryOpts,
      )
      summary = formatCompactSummary(rawSummary)
      break
    } catch (err) {
      if (!isPromptTooLong(err) || attempts >= MAX_COMPACT_STREAMING_RETRIES) {
        throw err
      }
      const tokenGap = parsePromptTooLongTokenGap(err)
      const truncated = truncateForPTLRetry(messagesForSummary, tokenGap)
      if (!truncated) throw new Error('Cannot compact: conversation too short to truncate further')
      messagesForSummary = truncated
      attempts++
    }
  }

  if (!summary) throw new Error('Failed to generate partial compact summary')

  const summaryMessage: NormalizedMessage = {
    uuid: createUUID(),
    role: 'user',
    content: wrapSummaryAsContext(summary),
    timestamp: new Date(),
  }

  // 根据方向组装结果
  const newMessages: NormalizedMessage[] =
    direction === 'up_to'
      ? [summaryMessage, ...toKeep]
      : [...toKeep, summaryMessage]

  const postCompactTokenCount = estimateMessagesTokens(newMessages)

  const boundaryMarker = createCompactBoundaryMessage({ trigger, preCompactTokenCount })
  // 对于 direction='from'，保留前段的 uuid 链信息
  if (direction === 'from' && toKeep.length > 0) {
    boundaryMarker.preservedSegment = {
      headUuid: toKeep[0]!.uuid,
      anchorUuid: summaryMessage.uuid,
      tailUuid: toKeep[toKeep.length - 1]!.uuid,
    }
  } else if (direction === 'up_to' && toKeep.length > 0) {
    boundaryMarker.preservedSegment = {
      headUuid: summaryMessage.uuid,
      anchorUuid: summaryMessage.uuid,
      tailUuid: toKeep[toKeep.length - 1]!.uuid,
    }
  }

  return {
    newMessages,
    boundaryMarker,
    preCompactTokenCount,
    postCompactTokenCount,
    trigger,
  }
}

// ── 内部辅助函数 ─────────────────────────────────────────────────────────────

function isPromptTooLong(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return (
    msg.includes('prompt_too_long') ||
    msg.includes('prompt is too long') ||
    msg.includes('context_length_exceeded') ||
    msg.includes('maximum context length')
  )
}

/**
 * 从 PTL 错误消息中解析 token 超量值。
 * Anthropic 错误格式：`"prompt is too long: 201000 tokens > 200000 maximum"`
 * 返回 undefined 表示无法解析（Vertex/Bedrock 格式不同）。
 */
function parsePromptTooLongTokenGap(err: unknown): number | undefined {
  const msg = err instanceof Error ? err.message : String(err)
  const match = msg.match(/prompt is too long[^0-9]*(\d+)\s*tokens?\s*>\s*(\d+)/i)
  if (!match) return undefined
  const actual = parseInt(match[1]!, 10)
  const limit = parseInt(match[2]!, 10)
  const gap = actual - limit
  return gap > 0 ? gap : undefined
}

/**
 * 按 token gap 截断最旧的若干 API round，一次性丢弃足够多的内容以通过 PTL 限制。
 * 无法解析 gap 时退化为丢弃 20% 的 round（来自 Claude Code truncateHeadForPTLRetry）。
 *
 * 若截断后首条消息是 assistant（API 规则要求首条必须是 user），
 * 则在头部插入 PTL_RETRY_MARKER 占位符。
 */
function truncateForPTLRetry(
  messages: NormalizedMessage[],
  tokenGap: number | undefined,
): NormalizedMessage[] | null {
  // 剥离上次重试插入的标记，防止它被当成独立 API round 导致进度停滞
  const input =
    messages[0]?.role === 'user' &&
    typeof messages[0].content === 'string' &&
    messages[0].content === PTL_RETRY_MARKER
      ? messages.slice(1)
      : messages

  const rounds = groupMessagesByApiRound(input)
  if (rounds.length < 2) return null

  let dropCount: number
  if (tokenGap !== undefined) {
    let acc = 0
    dropCount = 0
    for (const round of rounds) {
      acc += round.messages.reduce((s, m) => s + estimateMessageTokens(m), 0)
      dropCount++
      if (acc >= tokenGap) break
    }
  } else {
    // 无法解析 gap：退化为丢弃 20%（来自 Claude Code 注释 "dumb-but-safe fallback"）
    dropCount = Math.max(1, Math.floor(rounds.length * 0.2))
  }

  // 至少保留 1 个 round，确保摘要不为空
  dropCount = Math.min(dropCount, rounds.length - 1)
  if (dropCount < 1) return null

  const remaining = flattenApiRounds(rounds.slice(dropCount))

  // API 要求第一条消息必须是 user；若首条是 assistant，则插入占位标记
  if (remaining[0]?.role === 'assistant') {
    const marker: NormalizedMessage = {
      uuid: createUUID(),
      role: 'user',
      content: PTL_RETRY_MARKER,
      timestamp: new Date(),
    }
    return [marker, ...remaining]
  }
  return remaining
}
