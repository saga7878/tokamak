import { describe, it, expect } from 'vitest'
import { formatCompactSummary, wrapSummaryAsContext } from '../src/compaction/full/summary-formatter.js'

describe('formatCompactSummary', () => {
  it('extracts content from <summary> tags', () => {
    const raw = '<analysis>some analysis</analysis>\n<summary>This is the summary.</summary>'
    expect(formatCompactSummary(raw)).toBe('This is the summary.')
  })

  it('trims whitespace inside <summary> tags', () => {
    const raw = '<summary>  \n  content here  \n  </summary>'
    expect(formatCompactSummary(raw)).toBe('content here')
  })

  it('removes <analysis> block when no <summary> tag', () => {
    const raw = '<analysis>detailed analysis here</analysis>\nThis is the remaining content.'
    expect(formatCompactSummary(raw)).toBe('This is the remaining content.')
  })

  it('returns trimmed raw text when no tags present', () => {
    const raw = '  plain text response  '
    expect(formatCompactSummary(raw)).toBe('plain text response')
  })

  it('handles multiline summary content', () => {
    const raw = '<summary>\n1. First point\n2. Second point\n</summary>'
    expect(formatCompactSummary(raw)).toBe('1. First point\n2. Second point')
  })

  it('returns raw trimmed content when only analysis block and empty remainder', () => {
    const raw = '<analysis>analysis only</analysis>'
    // After removing analysis, remainder is empty → returns raw trimmed
    const result = formatCompactSummary(raw)
    expect(result).toBe('<analysis>analysis only</analysis>')
  })

  it('handles empty string by returning empty string', () => {
    expect(formatCompactSummary('')).toBe('')
  })
})

describe('wrapSummaryAsContext', () => {
  it('wraps summary in context tags', () => {
    const summary = 'This is a summary.'
    const result = wrapSummaryAsContext(summary)
    expect(result).toContain('<context>')
    expect(result).toContain('</context>')
    expect(result).toContain(summary)
  })

  it('includes contextual preface', () => {
    const result = wrapSummaryAsContext('summary text')
    expect(result).toContain('summary of the conversation so far')
  })

  it('preserves newlines in summary', () => {
    const summary = 'Line 1\nLine 2\nLine 3'
    const result = wrapSummaryAsContext(summary)
    expect(result).toContain('Line 1\nLine 2\nLine 3')
  })
})
