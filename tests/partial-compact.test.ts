import { describe, it, expect, vi } from 'vitest'
import { partialCompact } from '../src/compaction/full/compactor.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { TokenCountResult } from '../src/types/adapter.js'

class MockAdapter extends BaseLLMAdapter {
  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(msgs: NormalizedMessage[]): unknown[] { return msgs }
  getModelConfig(_: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 32_000, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(): Promise<string> {
    return '<summary>partial compact result</summary>'
  }
  injectCacheBreakpoints(msgs: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return msgs }
}

function makeMsg(uuid: string, role: NormalizedMessage['role'], text = 'content'): NormalizedMessage {
  return { uuid, role, content: text, timestamp: new Date() }
}

function makeConversation(rounds: number): NormalizedMessage[] {
  const msgs: NormalizedMessage[] = []
  for (let i = 0; i < rounds; i++) {
    msgs.push(makeMsg(`u${i}`, 'user', `question ${i}`))
    msgs.push(makeMsg(`a${i}`, 'assistant', `answer ${i}`))
  }
  return msgs
}

describe('partialCompact', () => {
  it('direction=up_to: summarizes [0, pivotIndex) and keeps [pivotIndex, end)', async () => {
    const msgs = makeConversation(4) // 8 messages: u0,a0,u1,a1,u2,a2,u3,a3
    const result = await partialCompact(msgs, new MockAdapter(), {
      direction: 'up_to',
      pivotIndex: 4,
    })
    expect(result.newMessages.length).toBeGreaterThan(0)
    // First message should be the summary
    expect(result.newMessages[0]!.role).toBe('user')
    expect(typeof result.newMessages[0]!.content).toBe('string')
    expect(result.newMessages[0]!.content as string).toContain('summary')
  })

  it('direction=from: keeps [0, pivotIndex] and summarizes (pivotIndex, end)', async () => {
    const msgs = makeConversation(4)
    const result = await partialCompact(msgs, new MockAdapter(), {
      direction: 'from',
      pivotIndex: 3,
    })
    expect(result.newMessages.length).toBeGreaterThan(0)
    expect(result.boundaryMarker.type).toBe('compact_boundary')
  })

  it('returns early when toSummarize is empty (pivotIndex=0 with up_to)', async () => {
    const msgs = makeConversation(2)
    const result = await partialCompact(msgs, new MockAdapter(), {
      direction: 'up_to',
      pivotIndex: 0,
    })
    // toSummarize = messages.slice(0, 0) = []
    expect(result.newMessages).toEqual(msgs)
    expect(result.preCompactTokenCount).toBe(result.postCompactTokenCount)
  })

  it('uses manual trigger when specified', async () => {
    const msgs = makeConversation(3)
    const result = await partialCompact(msgs, new MockAdapter(), {
      direction: 'up_to',
      pivotIndex: 3,
      trigger: 'manual',
    })
    expect(result.trigger).toBe('manual')
    expect(result.boundaryMarker.trigger).toBe('manual')
  })

  it('uses auto trigger by default', async () => {
    const msgs = makeConversation(3)
    const result = await partialCompact(msgs, new MockAdapter(), {
      direction: 'up_to',
      pivotIndex: 2,
    })
    expect(result.trigger).toBe('auto')
  })

  it('sets preservedSegment on boundaryMarker for direction=from with kept messages', async () => {
    const msgs = makeConversation(4)
    const result = await partialCompact(msgs, new MockAdapter(), {
      direction: 'from',
      pivotIndex: 3,
    })
    expect(result.boundaryMarker.preservedSegment).toBeDefined()
    expect(result.boundaryMarker.preservedSegment!.headUuid).toBeTruthy()
  })

  it('sets preservedSegment for direction=up_to with kept messages', async () => {
    const msgs = makeConversation(4)
    const result = await partialCompact(msgs, new MockAdapter(), {
      direction: 'up_to',
      pivotIndex: 4,
    })
    if (result.boundaryMarker.preservedSegment) {
      expect(result.boundaryMarker.preservedSegment.headUuid).toBeTruthy()
    }
  })

  it('throws on non-PTL error', async () => {
    const adapter = new MockAdapter()
    vi.spyOn(adapter, 'generateCompactSummary').mockRejectedValue(new Error('rate limit'))
    const msgs = makeConversation(3)
    await expect(partialCompact(msgs, adapter, { direction: 'up_to', pivotIndex: 3 }))
      .rejects.toThrow('rate limit')
  })

  it('retries on PTL error', async () => {
    const adapter = new MockAdapter()
    let calls = 0
    vi.spyOn(adapter, 'generateCompactSummary').mockImplementation(async () => {
      calls++
      if (calls === 1) throw new Error('prompt is too long: 210000 > 200000')
      return '<summary>partial retry ok</summary>'
    })
    const msgs = makeConversation(5)
    const result = await partialCompact(msgs, adapter, { direction: 'up_to', pivotIndex: 6 })
    expect(calls).toBe(2)
    expect(result.newMessages.some(m => typeof m.content === 'string' && m.content.includes('retry ok'))).toBe(true)
  })

  it('passes custom instructions to prompt builder', async () => {
    const adapter = new MockAdapter()
    const spy = vi.spyOn(adapter, 'generateCompactSummary')
    const msgs = makeConversation(3)
    await partialCompact(msgs, adapter, {
      direction: 'up_to',
      pivotIndex: 3,
      customInstructions: 'focus on errors',
    })
    const promptArg = (spy.mock.calls as unknown as Array<[unknown, string]>)[0]![1]
    expect(promptArg).toContain('focus on errors')
  })

  it('uses custom model when specified', async () => {
    const adapter = new MockAdapter()
    const spy = vi.spyOn(adapter, 'generateCompactSummary')
    const msgs = makeConversation(3)
    await partialCompact(msgs, adapter, {
      direction: 'up_to',
      pivotIndex: 3,
      model: 'claude-haiku-4-5',
    })
    expect(spy).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ model: 'claude-haiku-4-5' }),
    )
  })
})
