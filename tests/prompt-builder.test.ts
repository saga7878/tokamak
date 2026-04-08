import { describe, it, expect } from 'vitest'
import { buildCompactPrompt, buildPartialCompactPrompt, buildDedupAnnotation } from '../src/compaction/full/prompt-builder.js'

describe('buildCompactPrompt', () => {
  it('returns a non-empty string', () => {
    const prompt = buildCompactPrompt()
    expect(prompt.length).toBeGreaterThan(0)
  })

  it('includes CRITICAL tools preamble', () => {
    expect(buildCompactPrompt()).toContain('CRITICAL')
    expect(buildCompactPrompt()).toContain('Do NOT call any tools')
  })

  it('includes summary sections instruction', () => {
    expect(buildCompactPrompt()).toContain('Primary Request and Intent')
  })

  it('appends custom instructions when provided', () => {
    const prompt = buildCompactPrompt('focus on TypeScript changes')
    expect(prompt).toContain('focus on TypeScript changes')
    expect(prompt).toContain('Additional Instructions:')
  })

  it('trims whitespace-only custom instructions', () => {
    const withEmpty = buildCompactPrompt('   ')
    const withoutCustom = buildCompactPrompt()
    expect(withEmpty).toBe(withoutCustom)
  })

  it('does not add Additional Instructions when undefined', () => {
    const prompt = buildCompactPrompt(undefined)
    expect(prompt).not.toContain('Additional Instructions:')
  })

  it('includes no-tools reminder at the end', () => {
    expect(buildCompactPrompt()).toContain('REMINDER')
  })
})

describe('buildPartialCompactPrompt', () => {
  it('returns a non-empty string', () => {
    const prompt = buildPartialCompactPrompt()
    expect(prompt.length).toBeGreaterThan(0)
  })

  it('mentions RECENT portion context', () => {
    expect(buildPartialCompactPrompt()).toContain('RECENT')
  })

  it('appends custom instructions when provided', () => {
    const prompt = buildPartialCompactPrompt('include all error messages')
    expect(prompt).toContain('include all error messages')
    expect(prompt).toContain('Additional Instructions:')
  })

  it('trims whitespace-only custom instructions', () => {
    expect(buildPartialCompactPrompt('  ')).toBe(buildPartialCompactPrompt())
  })

  it('includes no-tools preamble', () => {
    expect(buildPartialCompactPrompt()).toContain('Do NOT call any tools')
  })
})

describe('buildDedupAnnotation', () => {
  it('returns empty string when no redundant scores', () => {
    const scores = [{ uuid: '1', score: 0.9, isRedundant: false, maxSimilarity: 0.3 }]
    expect(buildDedupAnnotation(scores, [{ uuid: '1' }])).toBe('')
  })

  it('includes redundant message positions', () => {
    const scores = [
      { uuid: '1', score: 0.2, isRedundant: true, maxSimilarity: 0.92 },
      { uuid: '2', score: 0.9, isRedundant: false, maxSimilarity: 0.3 },
    ]
    const msgs = [{ uuid: '1' }, { uuid: '2' }]
    const result = buildDedupAnnotation(scores, msgs)
    expect(result).toContain('position 1')
    expect(result).toContain('0.92')
    expect(result).not.toContain('position 2')
  })

  it('returns empty string for empty scores array', () => {
    expect(buildDedupAnnotation([], [])).toBe('')
  })

  it('includes Semantic Dedup Guidance header', () => {
    const scores = [{ uuid: 'a', score: 0.1, isRedundant: true, maxSimilarity: 0.95 }]
    const msgs = [{ uuid: 'a' }]
    const result = buildDedupAnnotation(scores, msgs)
    expect(result).toContain('## Semantic Dedup Guidance')
  })

  it('includes guidance to summarize aggressively', () => {
    const scores = [{ uuid: 'a', score: 0.1, isRedundant: true, maxSimilarity: 0.88 }]
    const msgs = [{ uuid: 'a' }]
    const result = buildDedupAnnotation(scores, msgs)
    expect(result).toContain('summarize these more aggressively')
  })
})
