import type { NormalizedMessage } from '../../types/message.js'
import type { CompactionResult } from '../../types/compaction.js'
import type { BaseLLMAdapter, GenerateSummaryOptions } from '../../types/adapter.js'
import { estimateMessagesTokens } from '../../token/estimator.js'
import { stripImages, createCompactBoundaryMessage, createUUID } from '../../utils/message-helpers.js'
import { buildIncrementalCompactPrompt } from './prompt-builder.js'
import { formatCompactSummary, wrapSummaryAsContext } from './summary-formatter.js'

export type IncrementalCompactOptions = {
  previousSummary: string
  trigger?: 'auto' | 'manual'
  customInstructions?: string
  messagesToKeepCount?: number
  model?: string
}

const MAX_COMPACT_OUTPUT_TOKENS = 20_000

export async function incrementalCompact(
  messages: NormalizedMessage[],
  adapter: BaseLLMAdapter,
  options: IncrementalCompactOptions,
): Promise<CompactionResult> {
  const trigger = options.trigger ?? 'auto'
  const preCompactTokenCount = estimateMessagesTokens(messages)

  const keepCount = options.messagesToKeepCount ?? 0
  const toSummarize = keepCount > 0 ? messages.slice(0, -keepCount) : messages
  const toKeep = keepCount > 0 ? messages.slice(-keepCount) : []

  const prompt = buildIncrementalCompactPrompt(options.previousSummary, options.customInstructions)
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
