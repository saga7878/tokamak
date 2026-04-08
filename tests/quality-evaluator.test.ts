import { describe, it, expect, vi } from 'vitest'
import {
  evaluateCompactionQuality,
  DEFAULT_QUALITY_EVALUATOR_CONFIG,
} from '../src/compaction/quality-evaluator.js'
import type { QualityEvaluatorConfig } from '../src/compaction/quality-evaluator.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { TokenCountResult, GenerateSummaryOptions } from '../src/types/adapter.js'
import type { CompactionResult } from '../src/types/compaction.js'

class MockAdapter extends BaseLLMAdapter {
  summaryResponse = ''

  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(msgs: NormalizedMessage[]): unknown[] { return msgs }
  getModelConfig(_: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 32_000, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(
    _messages: NormalizedMessage[],
    _prompt: string,
    _options: GenerateSummaryOptions,
  ): Promise<string> {
    return this.summaryResponse
  }
  injectCacheBreakpoints(msgs: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return msgs }
}

function makeMsg(uuid: string, role: NormalizedMessage['role'], text = 'content'): NormalizedMessage {
  return { uuid, role, content: text, timestamp: new Date() }
}

function makeCompactionResult(): CompactionResult {
  return {
    newMessages: [makeMsg('summary', 'user', '<context>Summary text</context>')],
    boundaryMarker: {
      uuid: 'bm1',
      type: 'compact_boundary',
      trigger: 'auto',
      preCompactTokenCount: 10000,
      timestamp: new Date(),
    },
    preCompactTokenCount: 10000,
    postCompactTokenCount: 500,
    trigger: 'auto',
  }
}

describe('evaluateCompactionQuality', () => {
  it('returns null when disabled', async () => {
    const adapter = new MockAdapter()
    const result = await evaluateCompactionQuality(
      [makeMsg('u1', 'user', 'hello')],
      makeCompactionResult(),
      adapter,
      { enabled: false },
    )
    expect(result).toBeNull()
  })

  it('returns null by default (disabled in defaults)', async () => {
    const adapter = new MockAdapter()
    const result = await evaluateCompactionQuality(
      [makeMsg('u1', 'user', 'hello')],
      makeCompactionResult(),
      adapter,
    )
    expect(result).toBeNull()
  })

  it('delegates to adapter when evaluateCompactionQuality is available', async () => {
    const adapter = new MockAdapter()
    const mockScore = {
      overall: 0.85,
      intentPreservation: 0.9,
      technicalDetailsRetention: 0.8,
      taskContinuityScore: 0.85,
      criticalInfoMissing: [],
    }
    adapter.evaluateCompactionQuality = vi.fn().mockResolvedValue(mockScore)

    const result = await evaluateCompactionQuality(
      [makeMsg('u1', 'user', 'hello')],
      makeCompactionResult(),
      adapter,
      { enabled: true, useAdapterEvaluator: true },
    )

    expect(result).not.toBeNull()
    expect(result!.score).toEqual(mockScore)
    expect(result!.passed).toBe(true)
    expect(adapter.evaluateCompactionQuality).toHaveBeenCalled()
  })

  it('parses score from LLM response', async () => {
    const adapter = new MockAdapter()
    adapter.summaryResponse = `Here is my evaluation:
<quality-score>
{
  "overall": 0.75,
  "intentPreservation": 0.8,
  "technicalDetailsRetention": 0.7,
  "taskContinuityScore": 0.75,
  "criticalInfoMissing": ["missing error details"]
}
</quality-score>`

    const result = await evaluateCompactionQuality(
      [makeMsg('u1', 'user', 'hello')],
      makeCompactionResult(),
      adapter,
      { enabled: true, useAdapterEvaluator: false },
    )

    expect(result).not.toBeNull()
    expect(result!.score.overall).toBe(0.75)
    expect(result!.score.intentPreservation).toBe(0.8)
    expect(result!.score.criticalInfoMissing).toContain('missing error details')
  })

  it('determines passed/failed based on threshold', async () => {
    const adapter = new MockAdapter()
    adapter.summaryResponse = `<quality-score>
{
  "overall": 0.5,
  "intentPreservation": 0.5,
  "technicalDetailsRetention": 0.5,
  "taskContinuityScore": 0.5,
  "criticalInfoMissing": []
}
</quality-score>`

    const result = await evaluateCompactionQuality(
      [makeMsg('u1', 'user', 'hello')],
      makeCompactionResult(),
      adapter,
      { enabled: true, useAdapterEvaluator: false, recompactThreshold: 0.6 },
    )

    expect(result).not.toBeNull()
    expect(result!.passed).toBe(false)
  })

  it('handles passing score correctly', async () => {
    const adapter = new MockAdapter()
    adapter.summaryResponse = `<quality-score>
{
  "overall": 0.9,
  "intentPreservation": 0.95,
  "technicalDetailsRetention": 0.85,
  "taskContinuityScore": 0.9,
  "criticalInfoMissing": []
}
</quality-score>`

    const result = await evaluateCompactionQuality(
      [makeMsg('u1', 'user', 'hello')],
      makeCompactionResult(),
      adapter,
      { enabled: true, useAdapterEvaluator: false, recompactThreshold: 0.6 },
    )

    expect(result).not.toBeNull()
    expect(result!.passed).toBe(true)
  })

  it('handles malformed JSON gracefully', async () => {
    const adapter = new MockAdapter()
    adapter.summaryResponse = `<quality-score>
{ this is not valid json }
</quality-score>`

    const result = await evaluateCompactionQuality(
      [makeMsg('u1', 'user', 'hello')],
      makeCompactionResult(),
      adapter,
      { enabled: true, useAdapterEvaluator: false },
    )

    // Should return null or a default failed result rather than throwing
    expect(result).not.toBeNull()
    expect(result!.passed).toBe(false)
    expect(result!.score.overall).toBe(0)
  })

  it('handles missing quality-score tags gracefully', async () => {
    const adapter = new MockAdapter()
    adapter.summaryResponse = 'No quality score tags in this response at all.'

    const result = await evaluateCompactionQuality(
      [makeMsg('u1', 'user', 'hello')],
      makeCompactionResult(),
      adapter,
      { enabled: true, useAdapterEvaluator: false },
    )

    expect(result).not.toBeNull()
    expect(result!.passed).toBe(false)
    expect(result!.score.overall).toBe(0)
  })

  it('defaults config values properly', () => {
    expect(DEFAULT_QUALITY_EVALUATOR_CONFIG.enabled).toBe(false)
    expect(DEFAULT_QUALITY_EVALUATOR_CONFIG.recompactThreshold).toBe(0.6)
    expect(DEFAULT_QUALITY_EVALUATOR_CONFIG.maxRecompactAttempts).toBe(1)
    expect(DEFAULT_QUALITY_EVALUATOR_CONFIG.useAdapterEvaluator).toBe(true)
  })
})
