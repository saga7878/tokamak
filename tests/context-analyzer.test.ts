import { describe, it, expect } from 'vitest'
import { analyzeContext } from '../src/utils/context-analyzer.js'
import type { NormalizedMessage } from '../src/types/message.js'

function makeMsg(uuid: string, role: NormalizedMessage['role'], content: NormalizedMessage['content']): NormalizedMessage {
  return { uuid, role, content, timestamp: new Date() }
}

describe('analyzeContext', () => {
  it('returns zero counts for empty messages', () => {
    const result = analyzeContext([])
    expect(result.totalTokens).toBe(0)
    expect(result.messageCount).toBe(0)
    expect(result.largestMessageTokens).toBe(0)
    expect(result.messagesSinceLastCompact).toBe(0)
  })

  it('counts messages correctly', () => {
    const msgs = [
      makeMsg('1', 'user', 'hello'),
      makeMsg('2', 'assistant', 'world'),
    ]
    const result = analyzeContext(msgs)
    expect(result.messageCount).toBe(2)
  })

  it('tracks messagesSinceLastCompact as full count when no boundary', () => {
    const msgs = [
      makeMsg('1', 'user', 'msg1'),
      makeMsg('2', 'assistant', 'msg2'),
    ]
    const result = analyzeContext(msgs)
    expect(result.messagesSinceLastCompact).toBe(2)
  })

  it('counts by role', () => {
    const msgs = [
      makeMsg('1', 'user', 'user content'),
      makeMsg('2', 'assistant', 'assistant content'),
      makeMsg('3', 'system', 'system content'),
    ]
    const result = analyzeContext(msgs)
    expect(result.byRole.user).toBeGreaterThan(0)
    expect(result.byRole.assistant).toBeGreaterThan(0)
    expect(result.byRole.system).toBeGreaterThan(0)
  })

  it('handles text block content', () => {
    const msgs = [
      makeMsg('1', 'user', [{ type: 'text', text: 'hello world this is text' }]),
    ]
    const result = analyzeContext(msgs)
    expect(result.byContentType.text).toBeGreaterThan(0)
  })

  it('handles tool_use block content', () => {
    const msgs = [
      makeMsg('1', 'assistant', [
        { type: 'tool_use', id: 'tu1', name: 'Read', input: { path: '/foo/bar' } },
      ]),
    ]
    const result = analyzeContext(msgs)
    expect(result.byContentType.toolUse).toBeGreaterThan(0)
  })

  it('handles tool_result block with string content', () => {
    const msgs = [
      makeMsg('1', 'user', [
        { type: 'tool_result', tool_use_id: 'tu1', content: 'file content here' },
      ]),
    ]
    const result = analyzeContext(msgs)
    expect(result.toolResults.count).toBe(1)
    expect(result.byContentType.toolResult).toBeGreaterThan(0)
  })

  it('handles tool_result block with array content', () => {
    const msgs = [
      makeMsg('1', 'user', [
        {
          type: 'tool_result',
          tool_use_id: 'tu1',
          content: [{ type: 'text' as const, text: 'nested text in tool result' }],
        },
      ]),
    ]
    const result = analyzeContext(msgs)
    expect(result.toolResults.count).toBe(1)
  })

  it('counts cleared tool results', () => {
    const msgs = [
      makeMsg('1', 'user', [
        { type: 'tool_result', tool_use_id: 'tu1', content: '[Old tool result content cleared]' },
      ]),
    ]
    const result = analyzeContext(msgs)
    expect(result.toolResults.clearedCount).toBe(1)
  })

  it('counts image blocks as 2000 tokens each', () => {
    const msgs = [
      makeMsg('1', 'user', [
        { type: 'image', source: { type: 'base64', data: 'abc' } },
      ]),
    ]
    const result = analyzeContext(msgs)
    expect(result.byContentType.image).toBe(2000)
  })

  it('handles thinking blocks', () => {
    const msgs = [
      makeMsg('1', 'assistant', [
        { type: 'thinking', thinking: 'Let me think about this...' },
      ]),
    ]
    const result = analyzeContext(msgs)
    expect(result.byContentType.thinking).toBeGreaterThan(0)
  })

  it('handles redacted_thinking blocks', () => {
    const msgs = [
      makeMsg('1', 'assistant', [
        { type: 'redacted_thinking', data: 'redacted data here' },
      ]),
    ]
    const result = analyzeContext(msgs)
    expect(result.byContentType.thinking).toBeGreaterThan(0)
  })

  it('handles other/unknown block types', () => {
    const msgs = [
      makeMsg('1', 'user', [
        { type: 'document' as never, source: { type: 'base64', data: 'pdf data here for testing' } },
      ]),
    ]
    const result = analyzeContext(msgs)
    expect(result.byContentType.other).toBeGreaterThan(0)
  })

  it('tracks largestMessageTokens', () => {
    const msgs = [
      makeMsg('1', 'user', 'small'),
      makeMsg('2', 'user', 'x'.repeat(4000)), // ~1000 tokens
    ]
    const result = analyzeContext(msgs)
    expect(result.largestMessageTokens).toBeGreaterThan(0)
  })

  it('handles compact boundary marker (stops counting messagesSinceLastCompact)', () => {
    const msgs = [
      makeMsg('1', 'user', 'before compact'),
      { uuid: 'b1', role: 'user' as const, content: 'boundary', timestamp: new Date(), _compactBoundary: true } as unknown as NormalizedMessage,
      makeMsg('3', 'user', 'after compact'),
    ]
    const result = analyzeContext(msgs)
    // Should stop counting at boundary → only messages after boundary counted
    expect(result.messagesSinceLastCompact).toBeLessThan(3)
  })

  it('totalTokens reflects all message tokens', () => {
    const msgs = [
      makeMsg('1', 'user', 'a'.repeat(400)), // 100 tokens
      makeMsg('2', 'assistant', 'b'.repeat(400)), // 100 tokens
    ]
    const result = analyzeContext(msgs)
    expect(result.totalTokens).toBeGreaterThan(0)
  })
})
