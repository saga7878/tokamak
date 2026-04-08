import { describe, it, expect } from 'vitest'
import type { CompactPromptStrategy } from '../src/types/compaction.js'
import {
  buildCompactPrompt,
  buildPartialCompactPrompt,
  buildIncrementalCompactPrompt,
} from '../src/compaction/full/prompt-builder.js'
import { claudeCompactPromptStrategy } from '../src/compaction/full/prompt-strategy.js'

describe('CompactPromptStrategy interface shape', () => {
  it('allows a minimal concrete implementation to satisfy the interface', () => {
    const stub: CompactPromptStrategy = {
      name: 'stub',
      buildFull: () => 'FULL',
      buildPartial: () => 'PARTIAL',
      buildIncremental: (opts) => `INC:${opts.previousSummary}`,
    }
    expect(stub.buildFull({})).toBe('FULL')
    expect(stub.buildPartial({})).toBe('PARTIAL')
    expect(stub.buildIncremental({ previousSummary: 'prev' })).toBe('INC:prev')
  })
})

describe('claudeCompactPromptStrategy byte-equality with legacy functions', () => {
  const cases: Array<{
    label: string
    customInstructions?: string
    dedupAnnotation?: string
  }> = [
    { label: 'empty' },
    { label: 'with customInstructions', customInstructions: 'focus on TypeScript changes' },
    { label: 'with dedupAnnotation', dedupAnnotation: '\n## Semantic Dedup Guidance\n- Message 5\n' },
    {
      label: 'with both',
      customInstructions: 'focus on tests',
      dedupAnnotation: '\n## Semantic Dedup Guidance\n- Message 3\n',
    },
  ]

  for (const c of cases) {
    it(`buildFull: ${c.label}`, () => {
      const merged = [c.customInstructions, c.dedupAnnotation].filter(Boolean).join('') || undefined
      expect(claudeCompactPromptStrategy.buildFull(c)).toBe(buildCompactPrompt(merged))
    })

    it(`buildPartial: ${c.label}`, () => {
      const merged = [c.customInstructions, c.dedupAnnotation].filter(Boolean).join('') || undefined
      expect(claudeCompactPromptStrategy.buildPartial(c)).toBe(buildPartialCompactPrompt(merged))
    })

    it(`buildIncremental: ${c.label}`, () => {
      const merged = [c.customInstructions, c.dedupAnnotation].filter(Boolean).join('') || undefined
      expect(
        claudeCompactPromptStrategy.buildIncremental({ ...c, previousSummary: 'PREV_SUMMARY' }),
      ).toBe(buildIncrementalCompactPrompt('PREV_SUMMARY', merged))
    })
  }

  it('name is "claude"', () => {
    expect(claudeCompactPromptStrategy.name).toBe('claude')
  })
})
