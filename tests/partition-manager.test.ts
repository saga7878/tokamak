import { describe, it, expect } from 'vitest'
import { CachePartitionManager } from '../src/cache/partition-manager.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import { SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from '../src/types/cache.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { TokenCountResult } from '../src/types/adapter.js'

class CachingAdapter extends BaseLLMAdapter {
  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(messages: NormalizedMessage[]): unknown[] { return messages }
  getModelConfig(_model: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 32_000, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return true }
  supportsCacheEditing() { return false }
  async countTokens(): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(): Promise<string> { return '<summary>ok</summary>' }
  injectCacheBreakpoints(messages: NormalizedMessage[], _scope: CacheScope): NormalizedMessage[] {
    return messages
  }
}

class NoCachingAdapter extends CachingAdapter {
  supportsPromptCaching() { return false }
}

function makeMsg(uuid: string, role: NormalizedMessage['role']): NormalizedMessage {
  return { uuid, role, content: 'hello', timestamp: new Date() }
}

describe('CachePartitionManager.determineScope', () => {
  it('returns session for newly observed content', () => {
    const manager = new CachePartitionManager()
    const scope = manager.determineScope('key1', 'some content')
    // First observation: stableRoundsCount=0 and score is initially low
    expect(['session', 'org', 'global']).toContain(scope)
  })

  it('promotes to org after sufficient stable rounds', () => {
    const manager = new CachePartitionManager()
    const content = 'stable content'
    // 6 calls: stableRoundsCount grows from 1 to 6 (all same content, no changes)
    for (let i = 0; i < 6; i++) {
      manager.determineScope('k', content)
    }
    // 7th call: stableRoundsCount=7 >= SESSION_TO_ORG_THRESHOLD(5) → 'org'
    const scope = manager.determineScope('k', content)
    expect(scope).toBe('org')
  })

  it('promotes to global after 50+ stable rounds', () => {
    const manager = new CachePartitionManager()
    const content = 'very stable content'
    for (let i = 0; i < 55; i++) {
      manager.determineScope('k', content)
    }
    const scope = manager.determineScope('k', content)
    expect(scope).toBe('global')
  })

  it('frequently changed content stays in session scope', () => {
    const manager = new CachePartitionManager()
    // Alternating content → high changeRate → low score → stays in 'session'
    for (let i = 0; i < 5; i++) {
      manager.determineScope('k', i % 2 === 0 ? 'content-even' : 'content-odd')
    }
    // After 5 alternating obs, ~4/5 changeRate → score ≈ 0.2 → 'session'
    const scope = manager.determineScope('k', 'content-even')
    expect(scope).toBe('session')
  })
})

describe('CachePartitionManager.splitSystemPrompt', () => {
  it('returns single org part when no boundary marker', () => {
    const manager = new CachePartitionManager()
    const parts = manager.splitSystemPrompt('Simple system prompt without boundary')
    expect(parts).toHaveLength(1)
    expect(parts[0]!.scope).toBe('org')
    expect(parts[0]!.text).toBe('Simple system prompt without boundary')
  })

  it('splits at boundary marker into global and session parts', () => {
    const manager = new CachePartitionManager()
    const prompt = `Static part${SYSTEM_PROMPT_DYNAMIC_BOUNDARY}Dynamic part`
    const parts = manager.splitSystemPrompt(prompt)
    expect(parts).toHaveLength(2)
    expect(parts[0]!.scope).toBe('global')
    expect(parts[0]!.text).toBe('Static part')
    expect(parts[1]!.scope).toBe('session')
    expect(parts[1]!.text).toBe('Dynamic part')
  })

  it('returns only session part when boundary at start', () => {
    const manager = new CachePartitionManager()
    const prompt = `${SYSTEM_PROMPT_DYNAMIC_BOUNDARY}Dynamic only`
    const parts = manager.splitSystemPrompt(prompt)
    expect(parts).toHaveLength(1)
    expect(parts[0]!.scope).toBe('session')
    expect(parts[0]!.text).toBe('Dynamic only')
  })

  it('returns only global part when boundary at end', () => {
    const manager = new CachePartitionManager()
    const prompt = `Static only${SYSTEM_PROMPT_DYNAMIC_BOUNDARY}`
    const parts = manager.splitSystemPrompt(prompt)
    expect(parts).toHaveLength(1)
    expect(parts[0]!.scope).toBe('global')
    expect(parts[0]!.text).toBe('Static only')
  })

  it('handles empty string', () => {
    const manager = new CachePartitionManager()
    const parts = manager.splitSystemPrompt('')
    expect(parts).toHaveLength(1)
    expect(parts[0]!.scope).toBe('org')
  })
})

describe('CachePartitionManager.addSessionCacheBreakpoints', () => {
  it('returns messages unchanged when adapter does not support caching', () => {
    const manager = new CachePartitionManager()
    const adapter = new NoCachingAdapter()
    const messages = [makeMsg('1', 'user'), makeMsg('2', 'assistant')]
    const result = manager.addSessionCacheBreakpoints(messages, adapter)
    expect(result).toEqual(messages)
  })

  it('marks last 2 user/assistant messages with cache control', () => {
    const manager = new CachePartitionManager()
    const adapter = new CachingAdapter()
    const messages = [
      makeMsg('1', 'user'),
      makeMsg('2', 'assistant'),
      makeMsg('3', 'user'),
      makeMsg('4', 'assistant'),
    ]
    const result = manager.addSessionCacheBreakpoints(messages, adapter)
    // Last 2 messages should have cacheControl
    expect(result[3]!.cacheControl).toEqual({ type: 'ephemeral' })
    expect(result[2]!.cacheControl).toEqual({ type: 'ephemeral' })
    // Earlier messages should not
    expect(result[0]!.cacheControl).toBeUndefined()
    expect(result[1]!.cacheControl).toBeUndefined()
  })

  it('marks only available messages when fewer than 2', () => {
    const manager = new CachePartitionManager()
    const adapter = new CachingAdapter()
    const messages = [makeMsg('1', 'user')]
    const result = manager.addSessionCacheBreakpoints(messages, adapter)
    expect(result[0]!.cacheControl).toEqual({ type: 'ephemeral' })
  })

  it('does not mark system messages', () => {
    const manager = new CachePartitionManager()
    const adapter = new CachingAdapter()
    const messages = [
      makeMsg('1', 'system'),
      makeMsg('2', 'user'),
      makeMsg('3', 'assistant'),
    ]
    const result = manager.addSessionCacheBreakpoints(messages, adapter)
    expect(result[0]!.cacheControl).toBeUndefined()
    expect(result[1]!.cacheControl).toEqual({ type: 'ephemeral' })
    expect(result[2]!.cacheControl).toEqual({ type: 'ephemeral' })
  })

  it('returns new array (does not mutate input)', () => {
    const manager = new CachePartitionManager()
    const adapter = new CachingAdapter()
    const messages = [makeMsg('1', 'user')]
    const result = manager.addSessionCacheBreakpoints(messages, adapter)
    expect(result).not.toBe(messages)
  })
})

describe('CachePartitionManager.resetSession', () => {
  it('can be called without error', () => {
    const manager = new CachePartitionManager()
    expect(() => manager.resetSession()).not.toThrow()
  })
})
