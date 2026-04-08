import { describe, it, expect, vi } from 'vitest'
import {
  isPromptTooLongError,
  tryReactiveCompact,
  PROMPT_TOO_LONG_ERROR_MESSAGE,
} from '../src/compaction/reactive-compact.js'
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
    return '<summary>compact summary</summary>'
  }
  injectCacheBreakpoints(msgs: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return msgs }
}

function makeMsg(uuid: string, role: NormalizedMessage['role']): NormalizedMessage {
  return { uuid, role, content: `content ${uuid}`, timestamp: new Date() }
}

describe('isPromptTooLongError', () => {
  it('detects prompt_too_long in message', () => {
    expect(isPromptTooLongError(new Error('prompt_too_long: error'))).toBe(true)
  })

  it('detects "prompt is too long" in message', () => {
    expect(isPromptTooLongError(new Error('prompt is too long: 200000 > 180000'))).toBe(true)
  })

  it('detects PROMPT_TOO_LONG_ERROR_MESSAGE constant', () => {
    expect(isPromptTooLongError(new Error(PROMPT_TOO_LONG_ERROR_MESSAGE))).toBe(true)
  })

  it('detects context_length_exceeded', () => {
    expect(isPromptTooLongError(new Error('context_length_exceeded'))).toBe(true)
  })

  it('detects maximum context length', () => {
    expect(isPromptTooLongError(new Error('maximum context length exceeded'))).toBe(true)
  })

  it('detects HTTP 413', () => {
    expect(isPromptTooLongError(new Error('HTTP 413 error'))).toBe(true)
  })

  it('detects Request Entity Too Large', () => {
    expect(isPromptTooLongError(new Error('Request Entity Too Large'))).toBe(true)
  })

  it('returns false for unrelated errors', () => {
    expect(isPromptTooLongError(new Error('API rate limit exceeded'))).toBe(false)
    expect(isPromptTooLongError(new Error('Network timeout'))).toBe(false)
    expect(isPromptTooLongError(new Error(''))).toBe(false)
  })

  it('handles non-Error objects', () => {
    expect(isPromptTooLongError('prompt_too_long error string')).toBe(true)
    expect(isPromptTooLongError({ message: 'random' })).toBe(false)
  })

  it('handles null/undefined', () => {
    expect(isPromptTooLongError(null)).toBe(false)
    expect(isPromptTooLongError(undefined)).toBe(false)
  })
})

describe('tryReactiveCompact', () => {
  it('returns success=false when hasAttempted=true', async () => {
    const result = await tryReactiveCompact(
      [makeMsg('1', 'user'), makeMsg('2', 'assistant'), makeMsg('3', 'user')],
      new MockAdapter(),
      { hasAttempted: true },
    )
    expect(result.success).toBe(false)
  })

  it('returns success=false when fewer than 3 messages', async () => {
    const result = await tryReactiveCompact(
      [makeMsg('1', 'user'), makeMsg('2', 'assistant')],
      new MockAdapter(),
      { hasAttempted: false },
    )
    expect(result.success).toBe(false)
  })

  it('returns success=true with result when compaction succeeds', async () => {
    const msgs = [
      makeMsg('1', 'user'),
      makeMsg('2', 'assistant'),
      makeMsg('3', 'user'),
      makeMsg('4', 'assistant'),
    ]
    const result = await tryReactiveCompact(msgs, new MockAdapter(), { hasAttempted: false })
    expect(result.success).toBe(true)
    expect(result.result).toBeDefined()
    expect(result.result!.newMessages).toBeDefined()
  })

  it('returns success=false when compaction throws', async () => {
    const adapter = new MockAdapter()
    vi.spyOn(adapter, 'generateCompactSummary').mockRejectedValue(new Error('Failed'))
    const msgs = [
      makeMsg('1', 'user'), makeMsg('2', 'assistant'),
      makeMsg('3', 'user'), makeMsg('4', 'assistant'),
      makeMsg('5', 'user'),
    ]
    const result = await tryReactiveCompact(msgs, adapter, { hasAttempted: false })
    expect(result.success).toBe(false)
  })

  it('passes compactOptions through to fullCompact', async () => {
    const adapter = new MockAdapter()
    const spy = vi.spyOn(adapter, 'generateCompactSummary')
    const msgs = [
      makeMsg('1', 'user'), makeMsg('2', 'assistant'),
      makeMsg('3', 'user'),
    ]
    await tryReactiveCompact(msgs, adapter, {
      hasAttempted: false,
      compactOptions: { customInstructions: 'focus on errors' },
    })
    expect(spy).toHaveBeenCalled()
  })
})
