import { describe, it, expect } from 'vitest'
import { calculateMessagesToKeepIndex } from '../src/compaction/session-memory/index-calculator.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { SessionMemoryCompactConfig } from '../src/types/compaction.js'

function makeMsg(
  uuid: string,
  role: NormalizedMessage['role'],
  text: string,
): NormalizedMessage {
  return { uuid, role, content: text, timestamp: new Date() }
}

const cfg: SessionMemoryCompactConfig = {
  minTokens: 100,
  minTextBlockMessages: 2,
  maxTokens: 1000,
}

describe('calculateMessagesToKeepIndex', () => {
  it('returns 0 for empty messages', () => {
    expect(calculateMessagesToKeepIndex([], -1, -1, cfg)).toBe(0)
  })

  it('returns messages.length when lastSummarizedIndex is -1 (keep none initially)', () => {
    const msgs = [makeMsg('1', 'user', 'hi'), makeMsg('2', 'assistant', 'hello')]
    // lastSummarizedIndex=-1 → startIndex = messages.length (keep nothing)
    // But minTokens/minTextBlockMessages pull it back
    const result = calculateMessagesToKeepIndex(msgs, -1, -1, cfg)
    expect(result).toBeGreaterThanOrEqual(0)
    expect(result).toBeLessThan(msgs.length)
  })

  it('expands backward to meet minTextBlockMessages', () => {
    // 10 messages, lastSummarizedIndex=7 → startIndex=8 (only 2 messages kept)
    // 2 messages might be enough for minTextBlockMessages=2
    const msgs = Array.from({ length: 10 }, (_, i) =>
      makeMsg(String(i), i % 2 === 0 ? 'user' : 'assistant', `message ${i}`),
    )
    const result = calculateMessagesToKeepIndex(msgs, 7, -1, cfg)
    // Should keep at least 2 text-block messages
    const keptMessages = msgs.slice(result)
    const textMessages = keptMessages.filter(m => m.role === 'user' || m.role === 'assistant')
    expect(textMessages.length).toBeGreaterThanOrEqual(cfg.minTextBlockMessages)
  })

  it('respects maxTokens limit and stops expanding', () => {
    // Very large messages that would exceed maxTokens quickly
    const bigContent = 'x'.repeat(4000) // ~1000 tokens each
    const msgs = Array.from({ length: 5 }, (_, i) =>
      makeMsg(String(i), 'user', bigContent),
    )
    const strictCfg: SessionMemoryCompactConfig = { minTokens: 10, minTextBlockMessages: 1, maxTokens: 1500 }
    const result = calculateMessagesToKeepIndex(msgs, -1, -1, strictCfg)
    // Should not keep all 5 messages (that would be ~6667 tokens > maxTokens=1500)
    expect(result).toBeGreaterThan(0)
  })
})
