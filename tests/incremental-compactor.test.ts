import { describe, it, expect, vi } from 'vitest'
import { incrementalCompact } from '../src/compaction/full/incremental-compactor.js'
import { buildIncrementalCompactPrompt } from '../src/compaction/full/prompt-builder.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { TokenCountResult, GenerateSummaryOptions } from '../src/types/adapter.js'

class MockAdapter extends BaseLLMAdapter {
  capturedPrompt = ''
  capturedMessages: NormalizedMessage[] = []

  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(msgs: NormalizedMessage[]): unknown[] { return msgs }
  getModelConfig(_: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 32_000, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(
    messages: NormalizedMessage[],
    prompt: string,
    _options: GenerateSummaryOptions,
  ): Promise<string> {
    this.capturedPrompt = prompt
    this.capturedMessages = messages
    return '<summary>Updated summary with new info</summary>'
  }
  injectCacheBreakpoints(msgs: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return msgs }
}

function makeMsg(uuid: string, role: NormalizedMessage['role'], text = 'content'): NormalizedMessage {
  return { uuid, role, content: text, timestamp: new Date() }
}

describe('incrementalCompact', () => {
  it('sends previous summary in prompt to adapter', async () => {
    const adapter = new MockAdapter()
    const messages = [
      makeMsg('u1', 'user', 'hello'),
      makeMsg('a1', 'assistant', 'hi there'),
    ]

    await incrementalCompact(messages, adapter, {
      previousSummary: 'This is the previous summary.',
    })

    expect(adapter.capturedPrompt).toContain('This is the previous summary.')
  })

  it('result has correct pre/post token counts', async () => {
    const adapter = new MockAdapter()
    // Use long messages so the original is larger than the summary
    const longText = 'x'.repeat(500)
    const messages = [
      makeMsg('u1', 'user', longText),
      makeMsg('a1', 'assistant', longText),
      makeMsg('u2', 'user', longText),
      makeMsg('a2', 'assistant', longText),
    ]

    const result = await incrementalCompact(messages, adapter, {
      previousSummary: 'prev',
    })

    expect(result.preCompactTokenCount).toBeGreaterThan(0)
    expect(result.postCompactTokenCount).toBeGreaterThan(0)
    // With enough original content, the summary should be smaller
    expect(result.postCompactTokenCount).toBeLessThanOrEqual(result.preCompactTokenCount)
  })

  it('result newMessages starts with summary message', async () => {
    const adapter = new MockAdapter()
    const messages = [
      makeMsg('u1', 'user', 'question'),
      makeMsg('a1', 'assistant', 'answer'),
    ]

    const result = await incrementalCompact(messages, adapter, {
      previousSummary: 'old summary',
    })

    expect(result.newMessages.length).toBeGreaterThanOrEqual(1)
    const firstMsg = result.newMessages[0]!
    expect(firstMsg.role).toBe('user')
    expect(typeof firstMsg.content).toBe('string')
    expect(firstMsg.content).toContain('<context>')
  })

  it('keeps specified messages at end', async () => {
    const adapter = new MockAdapter()
    const messages = [
      makeMsg('u1', 'user', 'old question'),
      makeMsg('a1', 'assistant', 'old answer'),
      makeMsg('u2', 'user', 'new question'),
      makeMsg('a2', 'assistant', 'new answer'),
    ]

    const result = await incrementalCompact(messages, adapter, {
      previousSummary: 'prev',
      messagesToKeepCount: 2,
    })

    // Should have summary + 2 kept messages
    expect(result.newMessages.length).toBe(3)
    expect(result.newMessages[1]!.uuid).toBe('u2')
    expect(result.newMessages[2]!.uuid).toBe('a2')
  })

  it('returns correct trigger in result', async () => {
    const adapter = new MockAdapter()
    const messages = [
      makeMsg('u1', 'user', 'q'),
      makeMsg('a1', 'assistant', 'a'),
    ]

    const resultAuto = await incrementalCompact(messages, adapter, {
      previousSummary: 'prev',
      trigger: 'auto',
    })
    expect(resultAuto.trigger).toBe('auto')

    const resultManual = await incrementalCompact(messages, adapter, {
      previousSummary: 'prev',
      trigger: 'manual',
    })
    expect(resultManual.trigger).toBe('manual')
  })
})

describe('buildIncrementalCompactPrompt', () => {
  it('includes <previous-summary> tags', () => {
    const prompt = buildIncrementalCompactPrompt('my old summary')
    expect(prompt).toContain('<previous-summary>')
    expect(prompt).toContain('</previous-summary>')
    expect(prompt).toContain('my old summary')
  })

  it('includes NO_TOOLS preamble text', () => {
    const prompt = buildIncrementalCompactPrompt('summary')
    expect(prompt).toContain('CRITICAL')
    expect(prompt).toContain('Do NOT call any tools')
  })

  it('includes NO_TOOLS trailer text', () => {
    const prompt = buildIncrementalCompactPrompt('summary')
    expect(prompt).toContain('REMINDER')
  })

  it('includes detailed analysis instruction', () => {
    const prompt = buildIncrementalCompactPrompt('summary')
    expect(prompt).toContain('analysis')
    expect(prompt).toContain('<analysis>')
  })

  it('includes custom instructions when provided', () => {
    const prompt = buildIncrementalCompactPrompt('summary', 'focus on errors')
    expect(prompt).toContain('focus on errors')
    expect(prompt).toContain('Additional instructions:')
  })

  it('omits custom instructions section when not provided', () => {
    const prompt = buildIncrementalCompactPrompt('summary')
    expect(prompt).not.toContain('Additional instructions:')
  })
})
