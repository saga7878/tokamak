import { describe, it, expect } from 'vitest'
import { roughTokenCount, estimateMessageTokens, estimateMessagesTokens } from '../src/token/estimator.js'
import type { NormalizedMessage } from '../src/types/message.js'

describe('roughTokenCount', () => {
  it('estimates text at ~1 token per 4 chars', () => {
    const text = 'a'.repeat(400)
    expect(roughTokenCount(text)).toBe(100)
  })

  it('estimates JSON at ~1 token per 2 chars (bytesPerToken=2)', () => {
    const text = 'a'.repeat(400)
    expect(roughTokenCount(text, 2)).toBe(200)
  })

  it('returns 0 for empty string', () => {
    expect(roughTokenCount('')).toBe(0)
  })
})

describe('estimateMessageTokens', () => {
  it('estimates text content message', () => {
    const msg: NormalizedMessage = {
      uuid: '1',
      role: 'user',
      content: 'a'.repeat(400),
      timestamp: new Date(),
    }
    expect(estimateMessageTokens(msg)).toBe(100)
  })

  it('estimates tool_use block by name + input', () => {
    const msg: NormalizedMessage = {
      uuid: '2',
      role: 'assistant',
      content: [
        {
          type: 'tool_use',
          id: 'tu_1',
          name: 'Read',
          input: { path: '/foo/bar' },
        },
      ],
      timestamp: new Date(),
    }
    const tokens = estimateMessageTokens(msg)
    expect(tokens).toBeGreaterThan(0)
  })

  it('estimates image block at 2000 tokens', () => {
    const msg: NormalizedMessage = {
      uuid: '3',
      role: 'user',
      content: [{ type: 'image', source: { type: 'base64', data: 'abc' } }],
      timestamp: new Date(),
    }
    expect(estimateMessageTokens(msg)).toBe(2000)
  })
})

describe('estimateMessagesTokens', () => {
  it('applies 4/3 conservative factor', () => {
    const messages: NormalizedMessage[] = [
      {
        uuid: '1',
        role: 'user',
        content: 'a'.repeat(400),
        timestamp: new Date(),
      },
    ]
    // raw = 100, with 4/3 factor = ceil(100 * 4/3) = ceil(133.33) = 134
    expect(estimateMessagesTokens(messages)).toBe(134)
  })

  it('includes system messages in token count (Claude Code parity)', () => {
    const messages: NormalizedMessage[] = [
      { uuid: '1', role: 'system', content: 'a'.repeat(400), timestamp: new Date() },
    ]
    // 修正：系统消息也算入 token 总量（来自 Claude Code 行为，系统提示常 50K+ tokens）
    expect(estimateMessagesTokens(messages)).toBeGreaterThan(0)
  })
})
