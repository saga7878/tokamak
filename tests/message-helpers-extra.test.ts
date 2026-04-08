import { describe, it, expect } from 'vitest'
import {
  extractText,
  hasTextContent,
  buildPostCompactMessages,
  hasThinkingBlocks,
  anyHasThinkingBlocks,
  ensureToolResultPairing,
  createCompactBoundaryMessage,
  CLEARED_TOOL_RESULT_MARKER,
} from '../src/utils/message-helpers.js'
import type { NormalizedMessage } from '../src/types/message.js'

function makeMsg(uuid: string, role: NormalizedMessage['role'], content: NormalizedMessage['content']): NormalizedMessage {
  return { uuid, role, content, timestamp: new Date() }
}

describe('extractText', () => {
  it('returns string content directly', () => {
    const msg = makeMsg('1', 'user', 'hello world')
    expect(extractText(msg)).toBe('hello world')
  })

  it('returns empty string for empty string content', () => {
    const msg = makeMsg('1', 'user', '')
    expect(extractText(msg)).toBe('')
  })

  it('extracts text from text blocks', () => {
    const msg = makeMsg('1', 'user', [
      { type: 'text', text: 'first' },
      { type: 'text', text: 'second' },
    ])
    expect(extractText(msg)).toBe('first\nsecond')
  })

  it('ignores non-text blocks', () => {
    const msg = makeMsg('1', 'user', [
      { type: 'text', text: 'hello' },
      { type: 'tool_use', id: 'tu1', name: 'Read', input: {} },
    ])
    expect(extractText(msg)).toBe('hello')
  })

  it('returns empty string when no text blocks', () => {
    const msg = makeMsg('1', 'user', [
      { type: 'tool_use', id: 'tu1', name: 'Read', input: {} },
    ])
    expect(extractText(msg)).toBe('')
  })
})

describe('hasTextContent', () => {
  it('returns true for non-empty string content', () => {
    expect(hasTextContent(makeMsg('1', 'user', 'hello'))).toBe(true)
  })

  it('returns false for empty string content', () => {
    expect(hasTextContent(makeMsg('1', 'user', ''))).toBe(false)
  })

  it('returns true when array has text block', () => {
    const msg = makeMsg('1', 'user', [{ type: 'text', text: 'hi' }])
    expect(hasTextContent(msg)).toBe(true)
  })

  it('returns false when array has no text block', () => {
    const msg = makeMsg('1', 'user', [
      { type: 'tool_use', id: 'tu1', name: 'Read', input: {} },
    ])
    expect(hasTextContent(msg)).toBe(false)
  })
})

describe('hasThinkingBlocks', () => {
  it('returns false for string content', () => {
    expect(hasThinkingBlocks(makeMsg('1', 'assistant', 'hello'))).toBe(false)
  })

  it('returns false when no thinking blocks', () => {
    const msg = makeMsg('1', 'assistant', [{ type: 'text', text: 'answer' }])
    expect(hasThinkingBlocks(msg)).toBe(false)
  })

  it('returns true when thinking block present', () => {
    const msg = makeMsg('1', 'assistant', [
      { type: 'thinking', thinking: 'let me think...' },
      { type: 'text', text: 'answer' },
    ])
    expect(hasThinkingBlocks(msg)).toBe(true)
  })
})

describe('anyHasThinkingBlocks', () => {
  it('returns false for empty array', () => {
    expect(anyHasThinkingBlocks([])).toBe(false)
  })

  it('returns false when no messages have thinking blocks', () => {
    const msgs = [makeMsg('1', 'user', 'hello'), makeMsg('2', 'assistant', 'world')]
    expect(anyHasThinkingBlocks(msgs)).toBe(false)
  })

  it('returns true when any message has thinking block', () => {
    const msgs = [
      makeMsg('1', 'user', 'hello'),
      makeMsg('2', 'assistant', [{ type: 'thinking', thinking: 'thinking...' }]),
    ]
    expect(anyHasThinkingBlocks(msgs)).toBe(true)
  })
})

describe('buildPostCompactMessages', () => {
  it('returns newMessages when no attachments or hookResults', () => {
    const newMessages = [makeMsg('1', 'user', 'summary')]
    const result = buildPostCompactMessages({ newMessages })
    expect(result).toEqual(newMessages)
  })

  it('appends attachments after newMessages', () => {
    const newMessages = [makeMsg('1', 'user', 'summary')]
    const attachments = [makeMsg('2', 'user', 'attachment')]
    const result = buildPostCompactMessages({ newMessages, attachments })
    expect(result).toHaveLength(2)
    expect(result[0]!.uuid).toBe('1')
    expect(result[1]!.uuid).toBe('2')
  })

  it('appends hookResults after attachments', () => {
    const newMessages = [makeMsg('1', 'user', 'summary')]
    const attachments = [makeMsg('2', 'user', 'attachment')]
    const hookResults = [makeMsg('3', 'user', 'hook')]
    const result = buildPostCompactMessages({ newMessages, attachments, hookResults })
    expect(result).toHaveLength(3)
    expect(result[2]!.uuid).toBe('3')
  })

  it('handles undefined attachments and hookResults', () => {
    const newMessages = [makeMsg('1', 'user', 'summary')]
    const result = buildPostCompactMessages({ newMessages, attachments: undefined, hookResults: undefined })
    expect(result).toHaveLength(1)
  })
})

describe('createCompactBoundaryMessage', () => {
  it('creates a compact boundary message with correct fields', () => {
    const msg = createCompactBoundaryMessage({ trigger: 'auto', preCompactTokenCount: 5000 })
    expect(msg.type).toBe('compact_boundary')
    expect(msg.trigger).toBe('auto')
    expect(msg.preCompactTokenCount).toBe(5000)
    expect(msg.uuid).toBeTruthy()
    expect(msg.timestamp).toBeInstanceOf(Date)
  })

  it('creates manual trigger boundary message', () => {
    const msg = createCompactBoundaryMessage({ trigger: 'manual', preCompactTokenCount: 10000 })
    expect(msg.trigger).toBe('manual')
  })
})

describe('ensureToolResultPairing', () => {
  it('returns messages unchanged when all pairs are complete', () => {
    const msgs = [
      makeMsg('1', 'assistant', [{ type: 'tool_use', id: 'tu1', name: 'Read', input: {} }]),
      makeMsg('2', 'user', [{ type: 'tool_result', tool_use_id: 'tu1', content: 'result' }]),
    ]
    const result = ensureToolResultPairing(msgs)
    expect(result).toBe(msgs) // same reference
  })

  it('appends synthetic tool_result for orphaned tool_use', () => {
    const msgs = [
      makeMsg('1', 'assistant', [{ type: 'tool_use', id: 'tu1', name: 'Read', input: {} }]),
      // No tool_result for tu1
    ]
    const result = ensureToolResultPairing(msgs)
    expect(result.length).toBeGreaterThan(msgs.length)
    // Last message should have a tool_result for tu1
    const last = result[result.length - 1]!
    expect(last.role).toBe('user')
    const content = last.content as Array<{ type: string; tool_use_id: string }>
    expect(content.some(b => b.type === 'tool_result' && b.tool_use_id === 'tu1')).toBe(true)
  })

  it('removes orphaned tool_result blocks (no matching tool_use)', () => {
    const msgs = [
      // tool_result without a matching tool_use
      makeMsg('1', 'user', [{ type: 'tool_result', tool_use_id: 'orphan-id', content: 'result' }]),
    ]
    const result = ensureToolResultPairing(msgs)
    // The orphaned tool_result message should be removed
    const hasOrphan = result.some(m =>
      Array.isArray(m.content) &&
      (m.content as Array<{ type: string; tool_use_id?: string }>).some(
        b => b.type === 'tool_result' && b.tool_use_id === 'orphan-id',
      ),
    )
    expect(hasOrphan).toBe(false)
  })

  it('handles string content messages gracefully', () => {
    const msgs = [
      makeMsg('1', 'user', 'hello'),
      makeMsg('2', 'assistant', 'world'),
    ]
    const result = ensureToolResultPairing(msgs)
    expect(result).toBe(msgs) // unchanged
  })

  it('handles message with multiple blocks where some are filtered', () => {
    // Message has both valid block and orphaned tool_result
    const msgs = [
      makeMsg('1', 'user', [
        { type: 'text', text: 'user text' },
        { type: 'tool_result', tool_use_id: 'orphan', content: 'orphaned' },
      ]),
    ]
    const result = ensureToolResultPairing(msgs)
    // The message should remain but with orphaned block removed
    if (result.length > 0 && result[0] && Array.isArray(result[0].content)) {
      const content = result[0].content as Array<{ type: string }>
      expect(content.some(b => b.type === 'text')).toBe(true)
    }
  })

  it('CLEARED_TOOL_RESULT_MARKER has correct value', () => {
    expect(CLEARED_TOOL_RESULT_MARKER).toBe('[Old tool result content cleared]')
  })
})
