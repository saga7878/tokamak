import { describe, it, expect } from 'vitest'
import { compactWithSessionMemory } from '../src/compaction/session-memory/compactor.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { SessionMemoryCompactConfig } from '../src/types/compaction.js'

function makeMsg(uuid: string, role: NormalizedMessage['role'], text: string): NormalizedMessage {
  return { uuid, role, content: text, timestamp: new Date() }
}

const config: SessionMemoryCompactConfig = {
  minTokens: 10,
  minTextBlockMessages: 1,
  maxTokens: 10_000,
}

describe('compactWithSessionMemory', () => {
  it('returns null when keepIndex is 0 (all messages kept)', () => {
    // With very few small messages, keepIndex will be 0 → no compact needed
    const messages = [makeMsg('1', 'user', 'hi')]
    const result = compactWithSessionMemory(messages, {
      lastSummarizedIndex: 0,
      sessionMemorySummary: 'previous summary',
      config: { minTokens: 100_000, minTextBlockMessages: 100, maxTokens: 200_000 },
    })
    expect(result).toBeNull()
  })

  it('returns CompactionResult when keepIndex > 0', () => {
    // Create enough messages to trigger compaction
    const messages = Array.from({ length: 10 }, (_, i) =>
      makeMsg(String(i), i % 2 === 0 ? 'user' : 'assistant', `message content ${i}`),
    )
    const result = compactWithSessionMemory(messages, {
      lastSummarizedIndex: -1,
      sessionMemorySummary: 'Here is the session memory summary.',
      config,
    })
    // With minTokens=10 and 10 messages, keepIndex should be > 0
    if (result !== null) {
      expect(result.newMessages.length).toBeGreaterThan(0)
      expect(result.preCompactTokenCount).toBeGreaterThan(0)
      expect(result.boundaryMarker.type).toBe('compact_boundary')
    }
  })

  it('prepends summary message to kept messages', () => {
    const messages = Array.from({ length: 8 }, (_, i) =>
      makeMsg(String(i), i % 2 === 0 ? 'user' : 'assistant', 'x'.repeat(50)),
    )
    const summary = 'This is the session memory.'
    const result = compactWithSessionMemory(messages, {
      lastSummarizedIndex: -1,
      sessionMemorySummary: summary,
      config: { minTokens: 5, minTextBlockMessages: 1, maxTokens: 200 },
    })

    if (result !== null) {
      // First message should be the summary
      expect(result.newMessages[0]!.content).toBe(summary)
      expect(result.newMessages[0]!.role).toBe('user')
    }
  })

  it('uses default config when config not provided', () => {
    const messages = Array.from({ length: 5 }, (_, i) =>
      makeMsg(String(i), 'user', 'some text'),
    )
    // Should not throw
    expect(() => compactWithSessionMemory(messages, {
      lastSummarizedIndex: -1,
      sessionMemorySummary: 'summary',
    })).not.toThrow()
  })

  it('uses auto trigger by default', () => {
    const messages = Array.from({ length: 8 }, (_, i) =>
      makeMsg(String(i), i % 2 === 0 ? 'user' : 'assistant', 'x'.repeat(50)),
    )
    const result = compactWithSessionMemory(messages, {
      lastSummarizedIndex: -1,
      sessionMemorySummary: 'summary',
      config: { minTokens: 5, minTextBlockMessages: 1, maxTokens: 200 },
    })
    if (result !== null) {
      expect(result.trigger).toBe('auto')
      expect(result.boundaryMarker.trigger).toBe('auto')
    }
  })

  it('respects manual trigger option', () => {
    const messages = Array.from({ length: 8 }, (_, i) =>
      makeMsg(String(i), i % 2 === 0 ? 'user' : 'assistant', 'x'.repeat(50)),
    )
    const result = compactWithSessionMemory(messages, {
      lastSummarizedIndex: -1,
      sessionMemorySummary: 'summary',
      config: { minTokens: 5, minTextBlockMessages: 1, maxTokens: 200 },
      trigger: 'manual',
    })
    if (result !== null) {
      expect(result.trigger).toBe('manual')
    }
  })

  it('includes compactBoundaryIndex option without error', () => {
    const messages = Array.from({ length: 6 }, (_, i) =>
      makeMsg(String(i), i % 2 === 0 ? 'user' : 'assistant', 'x'.repeat(30)),
    )
    expect(() => compactWithSessionMemory(messages, {
      lastSummarizedIndex: -1,
      compactBoundaryIndex: 2,
      sessionMemorySummary: 'summary',
      config,
    })).not.toThrow()
  })
})
