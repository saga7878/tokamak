import { describe, it, expect, vi } from 'vitest'
import { AnthropicAdapter } from '../src/adapters/anthropic.js'
import { OpenAIAdapter } from '../src/adapters/openai.js'
import { openaiCompactPromptStrategy } from '../src/compaction/full/prompt-strategy-openai.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { GenerateSummaryOptions, TokenCountResult } from '../src/types/adapter.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'

// ── Mock Anthropic client ─────────────────────────────────────────────────────

function makeAnthropicClient(overrides: Record<string, unknown> = {}) {
  return {
    beta: {
      messages: {
        countTokens: vi.fn().mockResolvedValue({ input_tokens: 150 }),
      },
    },
    messages: {
      create: vi.fn().mockResolvedValue({
        content: [{ type: 'text', text: '<summary>Anthropic summary.</summary>' }],
      }),
    },
    ...overrides,
  }
}

// ── Mock OpenAI client ────────────────────────────────────────────────────────

function makeOpenAIClient(overrides: Record<string, unknown> = {}) {
  return {
    chat: {
      completions: {
        create: vi.fn().mockResolvedValue({
          choices: [{ message: { content: 'OpenAI summary text' } }],
        }),
      },
    },
    ...overrides,
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeMsg(role: NormalizedMessage['role'], text: string): NormalizedMessage {
  return { uuid: 'x', role, content: text, timestamp: new Date() }
}

// ── AnthropicAdapter tests ────────────────────────────────────────────────────

describe('AnthropicAdapter', () => {
  describe('supportsPromptCaching', () => {
    it('returns true by default (enablePromptCaching not set)', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'claude-sonnet-4-6' })
      expect(adapter.supportsPromptCaching()).toBe(true)
    })

    it('returns false when enablePromptCaching=false', () => {
      const adapter = new AnthropicAdapter({
        client: makeAnthropicClient() as never,
        model: 'claude-sonnet-4-6',
        enablePromptCaching: false,
      })
      expect(adapter.supportsPromptCaching()).toBe(false)
    })
  })

  describe('supportsCacheEditing', () => {
    it('always returns false', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'claude-sonnet-4-6' })
      expect(adapter.supportsCacheEditing()).toBe(false)
    })
  })

  describe('getModelConfig', () => {
    it('returns config for known model (claude-sonnet-4-6)', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'claude-sonnet-4-6' })
      const config = adapter.getModelConfig('claude-sonnet-4-6')
      expect(config.contextWindowSize).toBe(200_000)
      expect(config.maxOutputTokens).toBe(128_000)
      expect(config.maxCompactOutputTokens).toBe(20_000)
    })

    it('returns config for claude-opus-4-6', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'claude-opus-4-6' })
      const config = adapter.getModelConfig('claude-opus-4-6')
      expect(config.contextWindowSize).toBe(200_000)
      expect(config.maxOutputTokens).toBe(32_000)
    })

    it('returns defaults for unknown model', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'unknown-model' })
      const config = adapter.getModelConfig('unknown-model')
      expect(config.contextWindowSize).toBe(200_000)
      expect(config.maxOutputTokens).toBe(32_000)
    })

    it('matches model via partial string (contains)', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'some-claude-haiku-4-5-version' })
      const config = adapter.getModelConfig('some-claude-haiku-4-5-version')
      expect(config.maxOutputTokens).toBe(8_096)
    })
  })

  describe('normalizeMessage', () => {
    it('normalizes simple message with role and content', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'claude-sonnet-4-6' })
      const raw = { role: 'user', content: 'Hello world' }
      const msg = adapter.normalizeMessage(raw)
      expect(msg.role).toBe('user')
      expect(msg.content).toBe('Hello world')
      expect(msg.uuid).toBeTruthy()
      expect(msg.timestamp).toBeInstanceOf(Date)
    })

    it('sets messageId when id field present', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'claude-sonnet-4-6' })
      const raw = { role: 'assistant', content: 'Hi', id: 'msg-123' }
      const msg = adapter.normalizeMessage(raw)
      expect(msg.messageId).toBe('msg-123')
    })

    it('does not set messageId when id field absent', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'claude-sonnet-4-6' })
      const raw = { role: 'assistant', content: 'Hi' }
      const msg = adapter.normalizeMessage(raw)
      expect(msg.messageId).toBeUndefined()
    })
  })

  describe('denormalizeMessages', () => {
    it('converts string content messages', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'claude-sonnet-4-6' })
      const msgs = [makeMsg('user', 'hello')]
      const result = adapter.denormalizeMessages(msgs) as Array<Record<string, unknown>>
      expect(result[0]!['role']).toBe('user')
      expect(result[0]!['content']).toBe('hello')
    })

    it('includes cache_control when present', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'claude-sonnet-4-6' })
      const msg: NormalizedMessage = {
        uuid: 'x', role: 'user', content: 'hello',
        timestamp: new Date(), cacheControl: { type: 'ephemeral' },
      }
      const result = adapter.denormalizeMessages([msg]) as Array<Record<string, unknown>>
      expect(result[0]!['cache_control']).toEqual({ type: 'ephemeral' })
    })

    it('does not include cache_control when absent', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'claude-sonnet-4-6' })
      const msgs = [makeMsg('user', 'hello')]
      const result = adapter.denormalizeMessages(msgs) as Array<Record<string, unknown>>
      expect(result[0]!['cache_control']).toBeUndefined()
    })

    it('converts tool_result blocks with is_error', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'claude-sonnet-4-6' })
      const msg: NormalizedMessage = {
        uuid: 'x', role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'error', is_error: true }],
        timestamp: new Date(),
      }
      const result = adapter.denormalizeMessages([msg]) as Array<Record<string, unknown>>
      const content = result[0]!['content'] as Array<Record<string, unknown>>
      expect(content[0]!['is_error']).toBe(true)
    })

    it('converts tool_result blocks without is_error', () => {
      const adapter = new AnthropicAdapter({ client: makeAnthropicClient() as never, model: 'claude-sonnet-4-6' })
      const msg: NormalizedMessage = {
        uuid: 'x', role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }],
        timestamp: new Date(),
      }
      const result = adapter.denormalizeMessages([msg]) as Array<Record<string, unknown>>
      const content = result[0]!['content'] as Array<Record<string, unknown>>
      expect(content[0]!['is_error']).toBeUndefined()
    })
  })

  describe('countTokens', () => {
    it('calls beta.messages.countTokens and returns token count', async () => {
      const client = makeAnthropicClient()
      const adapter = new AnthropicAdapter({ client: client as never, model: 'claude-sonnet-4-6' })
      const result = await adapter.countTokens([makeMsg('user', 'hello')])
      expect(result).not.toBeNull()
      expect(result!.tokens).toBe(150)
      expect(result!.isExact).toBe(true)
    })

    it('returns null when API throws', async () => {
      const client = makeAnthropicClient({
        beta: { messages: { countTokens: vi.fn().mockRejectedValue(new Error('Network error')) } },
      })
      const adapter = new AnthropicAdapter({ client: client as never, model: 'claude-sonnet-4-6' })
      const result = await adapter.countTokens([makeMsg('user', 'hello')])
      expect(result).toBeNull()
    })

    it('includes tools in request when provided', async () => {
      const client = makeAnthropicClient()
      const adapter = new AnthropicAdapter({ client: client as never, model: 'claude-sonnet-4-6' })
      const tools = [{ name: 'Read', description: 'read a file' }]
      await adapter.countTokens([makeMsg('user', 'hello')], tools)
      expect(client.beta.messages.countTokens).toHaveBeenCalledWith(
        expect.objectContaining({ tools: expect.anything() }),
      )
    })
  })

  describe('generateCompactSummary', () => {
    it('calls messages.create and returns text content', async () => {
      const client = makeAnthropicClient()
      const adapter = new AnthropicAdapter({ client: client as never, model: 'claude-sonnet-4-6' })
      const summary = await adapter.generateCompactSummary(
        [makeMsg('user', 'hello')],
        'summarize this',
        { maxOutputTokens: 1000 },
      )
      expect(summary).toContain('Anthropic summary')
    })

    it('uses custom model when specified in options', async () => {
      const client = makeAnthropicClient()
      const adapter = new AnthropicAdapter({ client: client as never, model: 'claude-sonnet-4-6' })
      await adapter.generateCompactSummary(
        [makeMsg('user', 'hello')],
        'summarize',
        { maxOutputTokens: 1000, model: 'claude-haiku-4-5' },
      )
      expect(client.messages.create).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'claude-haiku-4-5' }),
      )
    })

    it('throws when no text block returned', async () => {
      const client = makeAnthropicClient({
        messages: {
          create: vi.fn().mockResolvedValue({ content: [] }),
        },
      })
      const adapter = new AnthropicAdapter({ client: client as never, model: 'claude-sonnet-4-6' })
      await expect(
        adapter.generateCompactSummary([makeMsg('user', 'hello')], 'summarize', { maxOutputTokens: 1000 }),
      ).rejects.toThrow('no text output')
    })
  })

  describe('injectCacheBreakpoints', () => {
    it('returns messages unchanged when prompt caching disabled', () => {
      const adapter = new AnthropicAdapter({
        client: makeAnthropicClient() as never,
        model: 'claude-sonnet-4-6',
        enablePromptCaching: false,
      })
      const msgs = [makeMsg('user', 'hi'), makeMsg('assistant', 'hello')]
      const result = adapter.injectCacheBreakpoints(msgs, 'session')
      expect(result[0]!.cacheControl).toBeUndefined()
      expect(result[1]!.cacheControl).toBeUndefined()
    })

    it('marks last 2 messages with ephemeral cache control', () => {
      const adapter = new AnthropicAdapter({
        client: makeAnthropicClient() as never,
        model: 'claude-sonnet-4-6',
        enablePromptCaching: true,
      })
      const msgs = [
        makeMsg('user', 'q1'),
        makeMsg('assistant', 'a1'),
        makeMsg('user', 'q2'),
        makeMsg('assistant', 'a2'),
      ]
      const result = adapter.injectCacheBreakpoints(msgs, 'session')
      expect(result[2]!.cacheControl).toEqual({ type: 'ephemeral' })
      expect(result[3]!.cacheControl).toEqual({ type: 'ephemeral' })
      expect(result[0]!.cacheControl).toBeUndefined()
    })

    it('includes TTL when enable1hCacheTTL is true', () => {
      const adapter = new AnthropicAdapter({
        client: makeAnthropicClient() as never,
        model: 'claude-sonnet-4-6',
        enable1hCacheTTL: true,
      })
      const msgs = [makeMsg('user', 'hello')]
      const result = adapter.injectCacheBreakpoints(msgs, 'session')
      expect(result[0]!.cacheControl).toEqual({ type: 'ephemeral', ttl: '1h' })
    })
  })
})

// ── OpenAIAdapter tests ───────────────────────────────────────────────────────

describe('OpenAIAdapter', () => {
  describe('supportsPromptCaching / supportsCacheEditing', () => {
    it('always returns false for both', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      expect(adapter.supportsPromptCaching()).toBe(false)
      expect(adapter.supportsCacheEditing()).toBe(false)
    })
  })

  describe('getModelConfig', () => {
    it('returns config for gpt-4o', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const config = adapter.getModelConfig('gpt-4o')
      expect(config.contextWindowSize).toBe(128_000)
      expect(config.maxOutputTokens).toBe(16_384)
    })

    it('returns config for o3', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'o3' })
      const config = adapter.getModelConfig('o3')
      expect(config.contextWindowSize).toBe(200_000)
    })

    it('returns defaults for unknown model', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'unknown' })
      const config = adapter.getModelConfig('unknown')
      expect(config.contextWindowSize).toBe(128_000)
      expect(config.maxOutputTokens).toBe(4_096)
    })
  })

  describe('normalizeMessage', () => {
    it('normalizes string content', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const msg = adapter.normalizeMessage({ role: 'user', content: 'Hello' })
      expect(msg.role).toBe('user')
      expect(msg.content).toBe('Hello')
    })

    it('normalizes text block content', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const msg = adapter.normalizeMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello' }],
      })
      expect(Array.isArray(msg.content)).toBe(true)
      expect((msg.content as Array<{ type: string; text: string }>)[0]!.type).toBe('text')
    })

    it('normalizes tool_use block', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const msg = adapter.normalizeMessage({
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { path: '/foo' } }],
      })
      const content = msg.content as Array<{ type: string; id?: string }>
      expect(content[0]!.type).toBe('tool_use')
      expect(content[0]!.id).toBe('tu1')
    })

    it('normalizes function block as tool_use', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const msg = adapter.normalizeMessage({
        role: 'assistant',
        content: [{ type: 'function', id: 'f1', name: 'Read', arguments: '{}' }],
      })
      const content = msg.content as Array<{ type: string }>
      expect(content[0]!.type).toBe('tool_use')
    })

    it('normalizes tool_result block', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const msg = adapter.normalizeMessage({
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'result' }],
      })
      const content = msg.content as Array<{ type: string; tool_use_id?: string }>
      expect(content[0]!.type).toBe('tool_result')
      expect(content[0]!.tool_use_id).toBe('tu1')
    })

    it('normalizes unknown block type as text with JSON', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const unknownBlock = { type: 'unknown_type', data: 'something' }
      const msg = adapter.normalizeMessage({ role: 'user', content: [unknownBlock] })
      const content = msg.content as Array<{ type: string; text: string }>
      expect(content[0]!.type).toBe('text')
      expect(content[0]!.text).toContain('unknown_type')
    })

    it('handles non-array, non-string content by converting to string', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const msg = adapter.normalizeMessage({ role: 'user', content: 42 })
      expect(msg.content).toBe('42')
    })
  })

  describe('denormalizeMessages', () => {
    it('converts string content', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const msgs = [makeMsg('user', 'hello')]
      const result = adapter.denormalizeMessages(msgs) as Array<Record<string, unknown>>
      expect(result[0]!['content']).toBe('hello')
    })

    it('converts tool_use to function format', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const msg: NormalizedMessage = {
        uuid: 'x', role: 'assistant',
        content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { path: '/foo' } }],
        timestamp: new Date(),
      }
      const result = adapter.denormalizeMessages([msg]) as Array<Record<string, unknown>>
      const content = result[0]!['content'] as Array<Record<string, unknown>>
      expect(content[0]!['type']).toBe('function')
    })

    it('converts tool_result to tool format', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const msg: NormalizedMessage = {
        uuid: 'x', role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'result text' }],
        timestamp: new Date(),
      }
      const result = adapter.denormalizeMessages([msg]) as Array<Record<string, unknown>>
      const content = result[0]!['content'] as Array<Record<string, unknown>>
      expect(content[0]!['role']).toBe('tool')
      expect(content[0]!['tool_call_id']).toBe('tu1')
    })

    it('passes through other block types', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const msg: NormalizedMessage = {
        uuid: 'x', role: 'user',
        content: [{ type: 'text', text: 'hello' }],
        timestamp: new Date(),
      }
      const result = adapter.denormalizeMessages([msg]) as Array<Record<string, unknown>>
      const content = result[0]!['content'] as Array<{ type: string; text: string }>
      expect(content[0]!.type).toBe('text')
    })
  })

  describe('countTokens', () => {
    it('always returns null (no token count API)', async () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const result = await adapter.countTokens([makeMsg('user', 'hello')])
      expect(result).toBeNull()
    })
  })

  describe('generateCompactSummary', () => {
    it('calls chat.completions.create and returns text', async () => {
      const client = makeOpenAIClient()
      const adapter = new OpenAIAdapter({ client: client as never, model: 'gpt-4o' })
      const result = await adapter.generateCompactSummary(
        [makeMsg('user', 'hello')],
        'summarize',
        { maxOutputTokens: 1000 },
      )
      expect(result).toBe('OpenAI summary text')
    })

    it('uses custom model when specified', async () => {
      const client = makeOpenAIClient()
      const adapter = new OpenAIAdapter({ client: client as never, model: 'gpt-4o' })
      await adapter.generateCompactSummary(
        [makeMsg('user', 'hello')],
        'summarize',
        { maxOutputTokens: 1000, model: 'gpt-4-turbo' },
      )
      expect(client.chat.completions.create).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'gpt-4-turbo' }),
      )
    })

    it('throws when no text returned', async () => {
      const client = makeOpenAIClient({
        chat: {
          completions: {
            create: vi.fn().mockResolvedValue({ choices: [{ message: { content: null } }] }),
          },
        },
      })
      const adapter = new OpenAIAdapter({ client: client as never, model: 'gpt-4o' })
      await expect(
        adapter.generateCompactSummary([makeMsg('user', 'hello')], 'summarize', { maxOutputTokens: 1000 }),
      ).rejects.toThrow('no text output')
    })

    it('throws when choices is empty', async () => {
      const client = makeOpenAIClient({
        chat: {
          completions: {
            create: vi.fn().mockResolvedValue({ choices: [] }),
          },
        },
      })
      const adapter = new OpenAIAdapter({ client: client as never, model: 'gpt-4o' })
      await expect(
        adapter.generateCompactSummary([makeMsg('user', 'hello')], 'summarize', { maxOutputTokens: 1000 }),
      ).rejects.toThrow()
    })
  })

  describe('injectCacheBreakpoints', () => {
    it('returns messages unchanged (no cache support)', () => {
      const adapter = new OpenAIAdapter({ client: makeOpenAIClient() as never, model: 'gpt-4o' })
      const msgs = [makeMsg('user', 'hi'), makeMsg('assistant', 'hello')]
      const result = adapter.injectCacheBreakpoints(msgs, 'session')
      expect(result).toBe(msgs)
    })
  })
})

// ── BaseLLMAdapter tests ──────────────────────────────────────────

describe('BaseLLMAdapter.compactPromptStrategy', () => {
  class StubAdapter extends BaseLLMAdapter {
    normalizeMessage(raw: unknown): NormalizedMessage {
      return raw as NormalizedMessage
    }
    denormalizeMessages(m: NormalizedMessage[]): unknown[] { return m }
    getModelConfig(_model: string): ModelContextConfig {
      return { contextWindowSize: 100_000, maxOutputTokens: 4096, maxCompactOutputTokens: 20_000 }
    }
    supportsPromptCaching() { return false }
    supportsCacheEditing() { return false }
    async countTokens(_m: NormalizedMessage[], _t?: unknown[]): Promise<TokenCountResult | null> { return null }
    async generateCompactSummary(_m: NormalizedMessage[], _p: string, _o: GenerateSummaryOptions) { return '' }
    injectCacheBreakpoints(m: NormalizedMessage[], _s: CacheScope) { return m }
  }

  it('defaults to undefined (caller must fall back to claude strategy)', () => {
    const a = new StubAdapter()
    expect(a.compactPromptStrategy).toBeUndefined()
  })
})

describe('OpenAIAdapter.compactPromptStrategy', () => {
  it('returns openaiCompactPromptStrategy by default', () => {
    const adapter = new OpenAIAdapter({ client: {} as never, model: 'gpt-4o' })
    expect(adapter.compactPromptStrategy).toBe(openaiCompactPromptStrategy)
  })
})

describe('AnthropicAdapter.compactPromptStrategy', () => {
  it('returns undefined (inherits base default, falls back to claude at resolution time)', () => {
    const adapter = new AnthropicAdapter({ client: {} as never, model: 'claude-sonnet-4-6' })
    expect(adapter.compactPromptStrategy).toBeUndefined()
  })
})
