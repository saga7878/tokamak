import { describe, it, expect } from 'vitest'
import {
  bytesPerTokenForFileType,
  roughTokenCount,
  estimateMessageTokens,
  estimateMessagesTokens,
} from '../src/token/estimator.js'
import type { NormalizedMessage } from '../src/types/message.js'

function makeMsg(role: NormalizedMessage['role'], content: NormalizedMessage['content']): NormalizedMessage {
  return { uuid: '1', role, content, timestamp: new Date() }
}

describe('bytesPerTokenForFileType', () => {
  it('returns 2 for json', () => {
    expect(bytesPerTokenForFileType('json')).toBe(2)
  })

  it('returns 2 for jsonl', () => {
    expect(bytesPerTokenForFileType('jsonl')).toBe(2)
  })

  it('returns 2 for jsonc', () => {
    expect(bytesPerTokenForFileType('jsonc')).toBe(2)
  })

  it('returns 4 for other file types (default)', () => {
    expect(bytesPerTokenForFileType('ts')).toBe(4)
    expect(bytesPerTokenForFileType('py')).toBe(4)
    expect(bytesPerTokenForFileType('md')).toBe(4)
    expect(bytesPerTokenForFileType('')).toBe(4)
    expect(bytesPerTokenForFileType('txt')).toBe(4)
  })
})

describe('estimateMessageTokens - additional block types', () => {
  it('estimates thinking block by thinking content', () => {
    const msg = makeMsg('assistant', [
      { type: 'thinking', thinking: 'a'.repeat(400) },
    ])
    // 400 chars / 4 = 100 tokens
    expect(estimateMessageTokens(msg)).toBe(100)
  })

  it('estimates redacted_thinking by data length / 2', () => {
    const msg = makeMsg('assistant', [
      { type: 'redacted_thinking', data: 'a'.repeat(400) },
    ])
    // 400 chars / 2 = 200 tokens
    expect(estimateMessageTokens(msg)).toBe(200)
  })

  it('estimates unknown block type via JSON stringify', () => {
    const msg = makeMsg('user', [
      { type: 'document' as never, source: { type: 'base64', data: 'pdfdata' } },
    ])
    // Falls through to default: roughTokenCount(JSON.stringify(block))
    expect(estimateMessageTokens(msg)).toBeGreaterThan(0)
  })

  it('estimates tool_result with null/empty content as 0', () => {
    const msg = makeMsg('user', [
      { type: 'tool_result', tool_use_id: 'tu1', content: undefined as unknown as string },
    ])
    expect(estimateMessageTokens(msg)).toBe(0)
  })

  it('estimates tool_result with array content', () => {
    const msg = makeMsg('user', [
      {
        type: 'tool_result',
        tool_use_id: 'tu1',
        content: [
          { type: 'text' as const, text: 'a'.repeat(400) },
        ] as never,
      },
    ])
    // 400 chars / 4 = 100 tokens
    expect(estimateMessageTokens(msg)).toBe(100)
  })

  it('estimates tool_result with image in array content', () => {
    const msg = makeMsg('user', [
      {
        type: 'tool_result',
        tool_use_id: 'tu1',
        content: [
          { type: 'image' as const, source: { type: 'base64', data: 'x' } },
        ] as never,
      },
    ])
    expect(estimateMessageTokens(msg)).toBe(2000)
  })

  it('estimates tool_result with other nested types via JSON', () => {
    const msg = makeMsg('user', [
      {
        type: 'tool_result',
        tool_use_id: 'tu1',
        content: [
          { type: 'unknown' as never, data: 'something' },
        ] as never,
      },
    ])
    expect(estimateMessageTokens(msg)).toBeGreaterThan(0)
  })

  it('handles multiple blocks in message', () => {
    const msg = makeMsg('user', [
      { type: 'text', text: 'a'.repeat(400) }, // 100 tokens
      { type: 'image', source: { type: 'base64', data: 'x' } }, // 2000 tokens
    ])
    expect(estimateMessageTokens(msg)).toBe(2100)
  })
})

describe('estimateMessagesTokens', () => {
  it('includes system role messages (Claude Code parity, system prompts can be 50K+ tokens)', () => {
    const msgs = [
      makeMsg('system', 'big system prompt ' + 'x'.repeat(4000)),
      makeMsg('user', 'a'.repeat(400)),
    ]
    const withSystem = estimateMessagesTokens(msgs)
    const withoutSystem = estimateMessagesTokens([makeMsg('user', 'a'.repeat(400))])
    // 修正：系统消息必须算入，否则大系统提示导致压缩触发太晚
    expect(withSystem).toBeGreaterThan(withoutSystem)
  })

  it('applies 4/3 conservative factor to sum', () => {
    // user msg: 400 chars = 100 tokens
    // assistant msg: 400 chars = 100 tokens
    // total raw = 200, with 4/3 = ceil(200 * 4/3) = ceil(266.67) = 267
    const msgs = [
      makeMsg('user', 'a'.repeat(400)),
      makeMsg('assistant', 'a'.repeat(400)),
    ]
    expect(estimateMessagesTokens(msgs)).toBe(267)
  })
})

describe('roughTokenCount', () => {
  it('handles custom bytesPerToken', () => {
    expect(roughTokenCount('a'.repeat(100), 2)).toBe(50)
    expect(roughTokenCount('a'.repeat(100), 8)).toBe(13) // ceil(100/8) = 12.5 → 13
  })
})
