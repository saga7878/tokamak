import type { NormalizedMessage } from '../../types/message.js'
import type { CompactionResult, CompactPromptStrategy } from '../../types/compaction.js'
import type { BaseLLMAdapter, GenerateSummaryOptions } from '../../types/adapter.js'
import { estimateMessagesTokens } from '../../token/estimator.js'
import { stripImages, createCompactBoundaryMessage, createUUID } from '../../utils/message-helpers.js'
import { claudeCompactPromptStrategy } from './prompt-strategy.js'
import { formatCompactSummary, wrapSummaryAsContext } from './summary-formatter.js'

export type IncrementalCompactOptions = {
  previousSummary: string
  trigger?: 'auto' | 'manual'
  customInstructions?: string
  messagesToKeepCount?: number
  model?: string
  /**
   * 可选的 compact prompt 策略覆盖（per-call）。在 4 级解析链中优先级最高：
   * `per-call` → `coordinator config` → `adapter default` → `Claude fallback`。
   */
  promptStrategy?: CompactPromptStrategy | undefined
}

const MAX_COMPACT_OUTPUT_TOKENS = 20_000

export async function incrementalCompact(
  messages: NormalizedMessage[],
  adapter: BaseLLMAdapter,
  options: IncrementalCompactOptions,
): Promise<CompactionResult> {
  const trigger = options.trigger ?? 'auto'

  // 尽早解析策略——misconfigured strategy 应该在任何压缩工作开始前就失败
  const strategy: CompactPromptStrategy =
    options.promptStrategy
    ?? adapter.compactPromptStrategyFor(options.model)
    ?? claudeCompactPromptStrategy

  const preCompactTokenCount = estimateMessagesTokens(messages)

  const keepCount = options.messagesToKeepCount ?? 0
  const toSummarize = keepCount > 0 ? messages.slice(0, -keepCount) : messages
  const toKeep = keepCount > 0 ? messages.slice(-keepCount) : []

  const prompt = strategy.buildIncremental({
    previousSummary: options.previousSummary,
    customInstructions: options.customInstructions,
  })
  const messagesForSummary = stripImages(toSummarize)

  const summaryOpts: GenerateSummaryOptions = options.model !== undefined
    ? { maxOutputTokens: MAX_COMPACT_OUTPUT_TOKENS, model: options.model }
    : { maxOutputTokens: MAX_COMPACT_OUTPUT_TOKENS }

  const rawSummary = await adapter.generateCompactSummary(messagesForSummary, prompt, summaryOpts)
  const summary = formatCompactSummary(rawSummary)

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
