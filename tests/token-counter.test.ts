import { describe, it, expect, vi } from 'vitest'
import { TokenCounter } from '../src/token/counter.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { TokenCountResult } from '../src/types/adapter.js'

class MockAdapter extends BaseLLMAdapter {
  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(messages: NormalizedMessage[]): unknown[] { return messages }
  getModelConfig(_model: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 32_000, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(): Promise<TokenCountResult | null> {
    return { tokens: 500, isExact: true }
  }
  async generateCompactSummary(): Promise<string> { return '' }
  injectCacheBreakpoints(messages: NormalizedMessage[], _scope: CacheScope): NormalizedMessage[] {
    return messages
  }
}

class NullCountAdapter extends MockAdapter {
  async countTokens(): Promise<TokenCountResult | null> { return null }
}

class ThrowCountAdapter extends MockAdapter {
  async countTokens(): Promise<TokenCountResult | null> {
    throw new Error('API error')
  }
}

function makeMsg(text: string): NormalizedMessage {
  return { uuid: '1', role: 'user', content: text, timestamp: new Date() }
}

describe('TokenCounter.estimate', () => {
  it('returns estimated token count', () => {
    const counter = new TokenCounter(new MockAdapter())
    // 400 chars = 100 tokens, with 4/3 = 134
    const result = counter.estimate([makeMsg('a'.repeat(400))])
    expect(result).toBeGreaterThan(0)
  })

  it('returns 0 for empty messages array', () => {
    const counter = new TokenCounter(new MockAdapter())
    expect(counter.estimate([])).toBe(0)
  })
})

describe('TokenCounter.count', () => {
  it('returns exact count when adapter supports it', async () => {
    const counter = new TokenCounter(new MockAdapter())
    const result = await counter.count([makeMsg('hello')])
    expect(result.tokens).toBe(500)
    expect(result.isExact).toBe(true)
  })

  it('returns estimated count when adapter returns null', async () => {
    const counter = new TokenCounter(new NullCountAdapter())
    const result = await counter.count([makeMsg('a'.repeat(400))])
    expect(result.isExact).toBe(false)
    expect(result.tokens).toBeGreaterThan(0)
  })

  it('falls back to estimate when adapter throws', async () => {
    const counter = new TokenCounter(new ThrowCountAdapter())
    const result = await counter.count([makeMsg('a'.repeat(400))])
    expect(result.isExact).toBe(false)
    expect(result.tokens).toBeGreaterThan(0)
  })

  it('caches last exact count for countWithEstimation', async () => {
    const adapter = new MockAdapter()
    const counter = new TokenCounter(adapter)
    const messages = [makeMsg('hello')]
    await counter.count(messages)
    // Should use cached count
    const est = counter.countWithEstimation(messages)
    expect(est).toBe(500)
  })

  it('passes tools to adapter.countTokens', async () => {
    const adapter = new MockAdapter()
    const spy = vi.spyOn(adapter, 'countTokens')
    const counter = new TokenCounter(adapter)
    const tools = [{ name: 'Read', description: 'read a file' }]
    await counter.count([makeMsg('hello')], tools)
    expect(spy).toHaveBeenCalledWith(expect.anything(), tools)
  })
})

describe('TokenCounter.countWithEstimation', () => {
  it('returns lastApiResponseTokens when provided', () => {
    const counter = new TokenCounter(new MockAdapter())
    const result = counter.countWithEstimation([makeMsg('hello')], 12345)
    expect(result).toBe(12345)
  })

  it('uses cached exact count + new messages estimate when no lastApiResponseTokens', async () => {
    const counter = new TokenCounter(new MockAdapter())
    const base = [makeMsg('hello')]
    await counter.count(base) // caches 500
    const newMessages = [...base, makeMsg('new message')]
    const result = counter.countWithEstimation(newMessages)
    // 500 (cached) + estimate(new message)
    expect(result).toBeGreaterThan(500)
  })

  it('returns same cached count when no new messages', async () => {
    const counter = new TokenCounter(new MockAdapter())
    const messages = [makeMsg('hello')]
    await counter.count(messages)
    const result = counter.countWithEstimation(messages)
    expect(result).toBe(500)
  })

  it('falls back to estimate when no cached count', () => {
    const counter = new TokenCounter(new MockAdapter())
    const result = counter.countWithEstimation([makeMsg('a'.repeat(400))])
    expect(result).toBeGreaterThan(0)
  })
})
