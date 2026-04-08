import type { NormalizedMessage } from '../types/message.js'
import type { CompactionResult, CompactionQualityScore } from '../types/compaction.js'
import type { BaseLLMAdapter, GenerateSummaryOptions } from '../types/adapter.js'

export type QualityEvaluatorConfig = {
  enabled: boolean
  recompactThreshold: number
  /** 最大重压缩尝试次数（预留，当前版本仅评分不自动重压缩） */
  maxRecompactAttempts: number
  useAdapterEvaluator: boolean
}

export const DEFAULT_QUALITY_EVALUATOR_CONFIG: QualityEvaluatorConfig = {
  enabled: false,
  recompactThreshold: 0.6,
  maxRecompactAttempts: 1,
  useAdapterEvaluator: true,
}

export type QualityEvaluationResult = {
  score: CompactionQualityScore
  passed: boolean
  recompacted: boolean
  recompactResult?: CompactionResult
}

const DEFAULT_SCORE: CompactionQualityScore = {
  overall: 0,
  intentPreservation: 0,
  technicalDetailsRetention: 0,
  taskContinuityScore: 0,
  criticalInfoMissing: [],
}

export async function evaluateCompactionQuality(
  originalMessages: NormalizedMessage[],
  compactionResult: CompactionResult,
  adapter: BaseLLMAdapter,
  config: Partial<QualityEvaluatorConfig> = {},
): Promise<QualityEvaluationResult | null> {
  const mergedConfig: QualityEvaluatorConfig = {
    ...DEFAULT_QUALITY_EVALUATOR_CONFIG,
    ...config,
  }

  if (!mergedConfig.enabled) {
    return null
  }

  // Extract summary text from compaction result
  const summaryMsg = compactionResult.newMessages[0]
  const summaryText = summaryMsg && typeof summaryMsg.content === 'string'
    ? summaryMsg.content
    : ''

  // Delegate to adapter if available and configured
  if (
    mergedConfig.useAdapterEvaluator &&
    typeof adapter.evaluateCompactionQuality === 'function'
  ) {
    const adapterScore = await adapter.evaluateCompactionQuality(originalMessages, summaryText)
    if (adapterScore) {
      const passed = adapterScore.overall >= mergedConfig.recompactThreshold
      return {
        score: adapterScore,
        passed,
        recompacted: false,
      }
    }
  }

  // Built-in evaluation via LLM
  const evalPrompt = buildEvaluationPrompt(summaryText)
  const summaryOpts: GenerateSummaryOptions = { maxOutputTokens: 4_000 }

  try {
    const response = await adapter.generateCompactSummary(originalMessages, evalPrompt, summaryOpts)
    const score = parseQualityScore(response)
    const passed = score.overall >= mergedConfig.recompactThreshold

    return {
      score,
      passed,
      recompacted: false,
    }
  } catch {
    // On any error, return a failed evaluation rather than throwing
    return {
      score: { ...DEFAULT_SCORE },
      passed: false,
      recompacted: false,
    }
  }
}

function buildEvaluationPrompt(summaryText: string): string {
  return `You are evaluating the quality of a conversation summary. Analyze the summary below and provide a quality score.

<summary-to-evaluate>
${summaryText}
</summary-to-evaluate>

Evaluate the summary on these dimensions (score each 0.0 to 1.0):
1. overall: Overall quality of the summary
2. intentPreservation: How well the user's original intent and requests are preserved
3. technicalDetailsRetention: How well technical details (file names, function signatures, error messages) are retained
4. taskContinuityScore: How well the summary supports continuing the conversation without loss of context
5. criticalInfoMissing: List any critical information that appears to be missing

Output your evaluation as JSON inside <quality-score> tags:
<quality-score>
{
  "overall": 0.0,
  "intentPreservation": 0.0,
  "technicalDetailsRetention": 0.0,
  "taskContinuityScore": 0.0,
  "criticalInfoMissing": []
}
</quality-score>`
}

function parseQualityScore(response: string): CompactionQualityScore {
  const match = response.match(/<quality-score>([\s\S]*?)<\/quality-score>/)
  if (!match?.[1]) {
    return { ...DEFAULT_SCORE }
  }

  try {
    const parsed = JSON.parse(match[1].trim())
    return {
      overall: typeof parsed.overall === 'number' ? parsed.overall : 0,
      intentPreservation: typeof parsed.intentPreservation === 'number' ? parsed.intentPreservation : 0,
      technicalDetailsRetention: typeof parsed.technicalDetailsRetention === 'number' ? parsed.technicalDetailsRetention : 0,
      taskContinuityScore: typeof parsed.taskContinuityScore === 'number' ? parsed.taskContinuityScore : 0,
      criticalInfoMissing: Array.isArray(parsed.criticalInfoMissing) ? parsed.criticalInfoMissing : [],
    }
  } catch {
    return { ...DEFAULT_SCORE }
  }
}
