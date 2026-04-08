import { describe, it, expect, beforeEach } from 'vitest'
import type { NormalizedMessage } from '../src/types/message.js'
import type {
  CompactPromptStrategy,
  CompactPromptOptions,
  IncrementalCompactPromptOptions,
} from '../src/types/compaction.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { GenerateSummaryOptions, TokenCountResult } from '../src/types/adapter.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import { fullCompact, partialCompact } from '../src/compaction/full/compactor.js'
import { claudeCompactPromptStrategy } from '../src/compaction/full/prompt-strategy.js'
import { openaiCompactPromptStrategy } from '../src/compaction/full/prompt-strategy-openai.js'

// ── Test fixtures ─────────────────────────────────────────────────────────────

let capturedPrompt: string | null = null

class StubAdapter extends BaseLLMAdapter {
  private _strategy: CompactPromptStrategy | undefined = undefined

  setStrategy(s: CompactPromptStrategy | undefined) { this._strategy = s }
  override get compactPromptStrategy() { return this._strategy }

  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(m: NormalizedMessage[]): unknown[] { return m }
  getModelConfig(_m: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 4096, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(_m: NormalizedMessage[], _t?: unknown[]): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(_m: NormalizedMessage[], prompt: string, _o: GenerateSummaryOptions) {
    capturedPrompt = prompt
    return '<analysis>stub</analysis><summary>stub summary</summary>'
  }
  injectCacheBreakpoints(m: NormalizedMessage[], _s: CacheScope) { return m }
}

const SENTINEL_STRATEGY: CompactPromptStrategy = {
  name: 'sentinel',
  buildFull: (_opts: CompactPromptOptions) => 'SENTINEL_FULL_PROMPT',
  buildPartial: (_opts: CompactPromptOptions) => 'SENTINEL_PARTIAL_PROMPT',
  buildIncremental: (_opts: IncrementalCompactPromptOptions) => 'SENTINEL_INCREMENTAL_PROMPT',
}

function makeMessages(): NormalizedMessage[] {
  return [
    { uuid: 'u1', role: 'user', content: 'hello', timestamp: new Date() },
    { uuid: 'u2', role: 'assistant', content: 'hi', timestamp: new Date() },
    { uuid: 'u3', role: 'user', content: 'more', timestamp: new Date() },
    { uuid: 'u4', role: 'assistant', content: 'reply', timestamp: new Date() },
  ]
}

beforeEach(() => { capturedPrompt = null })

// ── fullCompact tests ─────────────────────────────────────────────────────────

describe('fullCompact prompt strategy resolution', () => {
  it('level 1: per-call options.promptStrategy wins', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(openaiCompactPromptStrategy)  // would normally win over Claude default
    await fullCompact(makeMessages(), adapter, { promptStrategy: SENTINEL_STRATEGY })
    expect(capturedPrompt).toBe('SENTINEL_FULL_PROMPT')
  })

  it('level 3: adapter.compactPromptStrategy wins when options.promptStrategy is absent', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(openaiCompactPromptStrategy)
    await fullCompact(makeMessages(), adapter, {})
    expect(capturedPrompt).toContain('# Task')  // OpenAI signature
    expect(capturedPrompt).toContain('# Required Sections')
  })

  it('level 4: claude fallback when both options and adapter are absent', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(undefined)
    await fullCompact(makeMessages(), adapter, {})
    expect(capturedPrompt).toContain('CRITICAL: Respond with TEXT ONLY')  // Claude signature
    expect(capturedPrompt).toContain('REMINDER')
  })
})

// ── partialCompact tests ──────────────────────────────────────────────────────

describe('partialCompact prompt strategy resolution', () => {
  it('level 1: per-call options.promptStrategy wins', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(openaiCompactPromptStrategy)
    await partialCompact(makeMessages(), adapter, {
      direction: 'up_to',
      pivotIndex: 2,
      promptStrategy: SENTINEL_STRATEGY,
    })
    expect(capturedPrompt).toBe('SENTINEL_PARTIAL_PROMPT')
  })

  it('level 3: adapter.compactPromptStrategy', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(openaiCompactPromptStrategy)
    await partialCompact(makeMessages(), adapter, { direction: 'up_to', pivotIndex: 2 })
    expect(capturedPrompt).toContain('# Task')
  })

  it('level 4: claude fallback', async () => {
    const adapter = new StubAdapter()
    await partialCompact(makeMessages(), adapter, { direction: 'up_to', pivotIndex: 2 })
    expect(capturedPrompt).toContain('CRITICAL: Respond with TEXT ONLY')
  })
})

// ── incrementalCompact tests ──────────────────────────────────────────────────

import { incrementalCompact } from '../src/compaction/full/incremental-compactor.js'

describe('incrementalCompact prompt strategy resolution', () => {
  it('level 1: per-call options.promptStrategy wins', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(openaiCompactPromptStrategy)
    await incrementalCompact(makeMessages(), adapter, {
      previousSummary: 'PREV',
      promptStrategy: SENTINEL_STRATEGY,
    })
    expect(capturedPrompt).toBe('SENTINEL_INCREMENTAL_PROMPT')
  })

  it('level 3: adapter.compactPromptStrategy', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(openaiCompactPromptStrategy)
    await incrementalCompact(makeMessages(), adapter, { previousSummary: 'PREV' })
    expect(capturedPrompt).toContain('# Task')
    expect(capturedPrompt).toContain('<previous-summary>')
    expect(capturedPrompt).toContain('PREV')
  })

  it('level 4: claude fallback', async () => {
    const adapter = new StubAdapter()
    await incrementalCompact(makeMessages(), adapter, { previousSummary: 'PREV' })
    expect(capturedPrompt).toContain('CRITICAL: Respond with TEXT ONLY')
    expect(capturedPrompt).toContain('PREV')
  })
})
