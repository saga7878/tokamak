import { describe, it, expect, vi } from 'vitest'
import { fullCompact } from '../src/compaction/full/compactor.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { GenerateSummaryOptions, TokenCountResult } from '../src/types/adapter.js'

class MockAdapter extends BaseLLMAdapter {
  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(messages: NormalizedMessage[]): unknown[] { return messages }
  getModelConfig(_model: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 32_000, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(): Promise<string> {
    return '<summary>ok</summary>'
  }
  injectCacheBreakpoints(messages: NormalizedMessage[], _scope: CacheScope): NormalizedMessage[] {
    return messages
  }
}

function makeMsg(uuid: string, role: NormalizedMessage['role'], text: string): NormalizedMessage {
  return { uuid, role, content: text, timestamp: new Date() }
}

/** Make a proper multi-round conversation (user → assistant → user → assistant ...) */
function makeConversation(rounds: number): NormalizedMessage[] {
  const msgs: NormalizedMessage[] = []
  for (let i = 0; i < rounds; i++) {
    msgs.push(makeMsg(`u${i}`, 'user', `question ${i}`))
    msgs.push(makeMsg(`a${i}`, 'assistant', `answer ${i}`))
  }
  return msgs
}

describe('fullCompact PTL retry', () => {
  it('succeeds on first attempt without PTL error', async () => {
    const adapter = new MockAdapter()
    const spy = vi.spyOn(adapter, 'generateCompactSummary')
    const messages = makeConversation(3)
    await fullCompact(messages, adapter)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('retries when PTL error with parseable token gap is thrown', async () => {
    const adapter = new MockAdapter()
    let callCount = 0
    vi.spyOn(adapter, 'generateCompactSummary').mockImplementation(async (msgs) => {
      callCount++
      if (callCount === 1) {
        // Simulate PTL error with 10000 token gap
        throw new Error('prompt is too long: 210000 tokens > 200000 maximum')
      }
      // Second call should have fewer messages
      return '<summary>retry ok</summary>'
    })

    // 5 rounds = 10 messages total, enough to drop some and retry
    const messages = makeConversation(5)
    const result = await fullCompact(messages, adapter)
    expect(callCount).toBe(2)
    // Result should contain the summary
    expect(result.newMessages.some(m => typeof m.content === 'string' && m.content.includes('retry ok'))).toBe(true)
  })

  it('retries with 20% fallback when PTL gap is unparseable', async () => {
    const adapter = new MockAdapter()
    let callCount = 0
    vi.spyOn(adapter, 'generateCompactSummary').mockImplementation(async () => {
      callCount++
      if (callCount === 1) {
        // Vertex/Bedrock format — no parseable token counts
        throw new Error('context_length_exceeded: input too long')
      }
      return '<summary>fallback ok</summary>'
    })

    const messages = makeConversation(10) // 10 rounds
    const result = await fullCompact(messages, adapter)
    expect(callCount).toBe(2)
    expect(result.newMessages.length).toBeGreaterThan(0)
  })

  it('throws after exceeding max retries', async () => {
    const adapter = new MockAdapter()
    vi.spyOn(adapter, 'generateCompactSummary').mockRejectedValue(
      new Error('prompt is too long: 210000 tokens > 200000 maximum'),
    )

    const messages = makeConversation(5)
    await expect(fullCompact(messages, adapter)).rejects.toThrow()
  })

  it('throws immediately on non-PTL error', async () => {
    const adapter = new MockAdapter()
    vi.spyOn(adapter, 'generateCompactSummary').mockRejectedValue(new Error('API rate limit'))

    const messages = makeConversation(3)
    await expect(fullCompact(messages, adapter)).rejects.toThrow('API rate limit')
  })
})
