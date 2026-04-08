import { describe, it, expect } from 'vitest'
import type { CompactPromptStrategy } from '../src/types/compaction.js'
import {
  buildCompactPrompt,
  buildPartialCompactPrompt,
  buildIncrementalCompactPrompt,
} from '../src/compaction/full/prompt-builder.js'
import { claudeCompactPromptStrategy } from '../src/compaction/full/prompt-strategy.js'
import { openaiCompactPromptStrategy } from '../src/compaction/full/prompt-strategy-openai.js'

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

describe('openaiCompactPromptStrategy structural acceptance checklist', () => {
  const claudeTools = ['Read', 'Bash', 'Grep', 'Glob', 'Edit', 'Write']
  const claudeToolsRegex = new RegExp(`\\b(${claudeTools.join('|')})\\b`)

  const claudeBaselineLength = buildCompactPrompt('').length

  describe('buildFull', () => {
    const out = openaiCompactPromptStrategy.buildFull({})

    it('contains required Markdown headers', () => {
      expect(out).toContain('# Task')
      expect(out).toContain('# Analysis Process')
      expect(out).toContain('# Required Sections')
      expect(out).toContain('# Example Output')
    })

    it('contains <analysis> and <summary> output delimiters', () => {
      expect(out).toContain('<analysis>')
      expect(out).toContain('</analysis>')
      expect(out).toContain('<summary>')
      expect(out).toContain('</summary>')
    })

    it('contains all 9 section labels from the Claude template', () => {
      const labels = [
        'Primary Request and Intent',
        'Key Technical Concepts',
        'Files and Code Sections',
        'Errors and fixes',
        'Problem Solving',
        'All user messages',
        'Pending Tasks',
        'Current Work',
        'Optional Next Step',
      ]
      for (const label of labels) {
        expect(out).toContain(label)
      }
    })

    it('does NOT contain Claude Code tool names as whole words', () => {
      expect(out).not.toMatch(claudeToolsRegex)
    })

    it('does NOT contain the Claude NO_TOOLS_TRAILER text', () => {
      expect(out).not.toContain('REMINDER: Do NOT call any tools')
    })

    it('is strictly shorter than the Claude baseline prompt', () => {
      expect(out.length).toBeLessThan(claudeBaselineLength)
    })

    it('omits the Additional Instructions section when both opts are empty', () => {
      expect(out).not.toContain('# Additional Instructions')
    })

    it('includes the Additional Instructions section when customInstructions is set', () => {
      const withCustom = openaiCompactPromptStrategy.buildFull({ customInstructions: 'focus on tests' })
      expect(withCustom).toContain('# Additional Instructions')
      expect(withCustom).toContain('focus on tests')
    })

    it('includes dedupAnnotation when set', () => {
      const withDedup = openaiCompactPromptStrategy.buildFull({
        dedupAnnotation: '\n## Semantic Dedup Guidance\n- Message 3\n',
      })
      expect(withDedup).toContain('Semantic Dedup Guidance')
    })
  })

  describe('buildPartial', () => {
    it('uses the same header structure and still references <analysis>/<summary>', () => {
      const out = openaiCompactPromptStrategy.buildPartial({})
      expect(out).toContain('# Task')
      expect(out).toContain('# Required Sections')
      expect(out).toContain('<analysis>')
      expect(out).toContain('<summary>')
      expect(out).not.toMatch(claudeToolsRegex)
    })

    it('mentions the partial-only semantic (focuses on recent segment)', () => {
      const out = openaiCompactPromptStrategy.buildPartial({})
      // Partial prompts must indicate they only summarize the recent/tail portion,
      // not the whole conversation.
      expect(out.toLowerCase()).toMatch(/recent|this segment|portion/)
    })
  })

  describe('buildIncremental', () => {
    it('wraps previousSummary in a <previous-summary> block', () => {
      const out = openaiCompactPromptStrategy.buildIncremental({ previousSummary: 'PREV_SUMMARY_CONTENT' })
      expect(out).toContain('<previous-summary>')
      expect(out).toContain('PREV_SUMMARY_CONTENT')
      expect(out).toContain('</previous-summary>')
    })

    it('still uses markdown header scaffolding', () => {
      const out = openaiCompactPromptStrategy.buildIncremental({ previousSummary: 'X' })
      expect(out).toContain('# Task')
    })
  })

  it('name is "openai"', () => {
    expect(openaiCompactPromptStrategy.name).toBe('openai')
  })
})
