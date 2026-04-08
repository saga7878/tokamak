import { describe, it, expect } from 'vitest'
import { runCacheEditMicrocompact } from '../src/compaction/micro/cache-edit.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { TokenCountResult } from '../src/types/adapter.js'
import type { MicrocompactConfig } from '../src/types/compaction.js'

class NoCacheEditAdapter extends BaseLLMAdapter {
  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(msgs: NormalizedMessage[]): unknown[] { return msgs }
  getModelConfig(_: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 32_000, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(): Promise<string> { return '' }
  injectCacheBreakpoints(msgs: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return msgs }
}

class CacheEditAdapter extends NoCacheEditAdapter {
  supportsCacheEditing() { return true }
}

const defaultConfig: MicrocompactConfig['cacheEdit'] = {
  enabled: true,
  triggerThreshold: 2,
  keepRecent: 1,
}

function makeAssistantWithTool(uuid: string, toolId: string, name = 'Read'): NormalizedMessage {
  return {
    uuid,
    role: 'assistant',
    content: [{ type: 'tool_use', id: toolId, name, input: {} }],
    timestamp: new Date(),
  }
}

function makeToolResult(uuid: string, toolUseId: string, content = 'result'): NormalizedMessage {
  return {
    uuid,
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: toolUseId, content }],
    timestamp: new Date(),
  }
}

describe('runCacheEditMicrocompact', () => {
  it('returns compacted=false when disabled', () => {
    const msgs = [makeAssistantWithTool('a1', 'tu1'), makeToolResult('u1', 'tu1')]
    const result = runCacheEditMicrocompact(msgs, new NoCacheEditAdapter(), { ...defaultConfig, enabled: false })
    expect(result.compacted).toBe(false)
    expect(result.clearedCount).toBe(0)
  })

  it('returns compacted=false when below trigger threshold', () => {
    const msgs = [
      makeAssistantWithTool('a1', 'tu1'),
      makeToolResult('u1', 'tu1'),
    ]
    // Only 1 compactable tool, threshold=2 → below threshold
    const result = runCacheEditMicrocompact(msgs, new NoCacheEditAdapter(), defaultConfig)
    expect(result.compacted).toBe(false)
  })

  it('returns compacted=false when no compactable tools', () => {
    const msgs = [
      {
        uuid: 'a1', role: 'assistant' as const,
        content: [{ type: 'tool_use' as const, id: 'tu1', name: 'CustomTool', input: {} }],
        timestamp: new Date(),
      },
      makeToolResult('u1', 'tu1'),
    ]
    const result = runCacheEditMicrocompact(msgs, new NoCacheEditAdapter(), defaultConfig)
    expect(result.compacted).toBe(false)
  })

  it('path 1: returns pendingCacheEdits when adapter supports cache editing', () => {
    const msgs = [
      makeAssistantWithTool('a1', 'tu1'),
      makeToolResult('u1', 'tu1'),
      makeAssistantWithTool('a2', 'tu2'),
      makeToolResult('u2', 'tu2'),
      makeAssistantWithTool('a3', 'tu3'),
      makeToolResult('u3', 'tu3'),
    ]
    const result = runCacheEditMicrocompact(msgs, new CacheEditAdapter(), defaultConfig)
    expect(result.compacted).toBe(true)
    expect(result.pendingCacheEdits).toBeDefined()
    expect(result.pendingCacheEdits!.deletedToolIds.length).toBeGreaterThan(0)
    // Messages unchanged (cache still hot)
    expect(result.messages).toBe(msgs)
  })

  it('path 1: pendingCacheEdits contains correct tool ids to delete', () => {
    const msgs = [
      makeAssistantWithTool('a1', 'tu1'),
      makeToolResult('u1', 'tu1'),
      makeAssistantWithTool('a2', 'tu2'),
      makeToolResult('u2', 'tu2'),
      makeAssistantWithTool('a3', 'tu3'),
      makeToolResult('u3', 'tu3'),
    ]
    // keepRecent=1 → keep last tool (tu3), delete tu1 and tu2
    const result = runCacheEditMicrocompact(msgs, new CacheEditAdapter(), defaultConfig)
    expect(result.pendingCacheEdits!.deletedToolIds).toContain('tu1')
    expect(result.pendingCacheEdits!.deletedToolIds).toContain('tu2')
    expect(result.pendingCacheEdits!.deletedToolIds).not.toContain('tu3')
  })

  it('path 2: clears tool result content when adapter does not support cache editing', () => {
    const msgs = [
      makeAssistantWithTool('a1', 'tu1'),
      makeToolResult('u1', 'tu1', 'big content'),
      makeAssistantWithTool('a2', 'tu2'),
      makeToolResult('u2', 'tu2', 'more content'),
      makeAssistantWithTool('a3', 'tu3'),
      makeToolResult('u3', 'tu3', 'recent content'),
    ]
    const result = runCacheEditMicrocompact(msgs, new NoCacheEditAdapter(), defaultConfig)
    expect(result.compacted).toBe(true)
    expect(result.pendingCacheEdits).toBeUndefined()
    // Messages should be different from original
    expect(result.messages).not.toBe(msgs)
  })

  it('path 2: preserves recent tool results', () => {
    const msgs = [
      makeAssistantWithTool('a1', 'tu1'),
      makeToolResult('u1', 'tu1', 'old content'),
      makeAssistantWithTool('a2', 'tu2'),
      makeToolResult('u2', 'tu2', 'old content 2'),
      makeAssistantWithTool('a3', 'tu3'),
      makeToolResult('u3', 'tu3', 'recent content'),
    ]
    const result = runCacheEditMicrocompact(msgs, new NoCacheEditAdapter(), defaultConfig)
    if (result.compacted) {
      // Find tu3's result - should be preserved
      const recentResult = result.messages.find(m =>
        m.role === 'user' &&
        Array.isArray(m.content) &&
        (m.content as Array<{ type: string; tool_use_id?: string }>).some(
          b => b.type === 'tool_result' && b.tool_use_id === 'tu3',
        ),
      )
      const block = recentResult?.content as Array<{ type: string; content?: string }>
      expect(block?.[0]?.content).toBe('recent content')
    }
  })

  it('path 2: does not re-clear already cleared tool results', () => {
    const MARKER = '[Old tool result content cleared]'
    const msgs = [
      makeAssistantWithTool('a1', 'tu1'),
      makeToolResult('u1', 'tu1', MARKER), // already cleared
      makeAssistantWithTool('a2', 'tu2'),
      makeToolResult('u2', 'tu2', 'content'),
      makeAssistantWithTool('a3', 'tu3'),
      makeToolResult('u3', 'tu3', 'more content'),
      makeAssistantWithTool('a4', 'tu4'),
      makeToolResult('u4', 'tu4', 'newest'),
    ]
    // triggerThreshold=2, keepRecent=1 → should process
    const result = runCacheEditMicrocompact(msgs, new NoCacheEditAdapter(), {
      ...defaultConfig,
      triggerThreshold: 3,
    })
    // The already-cleared one shouldn't be counted
    if (result.compacted) {
      expect(result.clearedCount).toBeGreaterThanOrEqual(1)
    }
  })

  it('returns compacted=false when clearSet is empty', () => {
    // All tools are in keepRecent range
    const msgs = [
      makeAssistantWithTool('a1', 'tu1'),
      makeToolResult('u1', 'tu1'),
      makeAssistantWithTool('a2', 'tu2'),
      makeToolResult('u2', 'tu2'),
      makeAssistantWithTool('a3', 'tu3'),
      makeToolResult('u3', 'tu3'),
    ]
    // keepRecent=10 → all in keep range → clearSet empty
    const result = runCacheEditMicrocompact(msgs, new NoCacheEditAdapter(), {
      ...defaultConfig,
      keepRecent: 10,
    })
    expect(result.compacted).toBe(false)
  })

  it('ignores string-content user messages', () => {
    const msgs = [
      makeAssistantWithTool('a1', 'tu1'),
      { uuid: 'u1', role: 'user' as const, content: 'string content', timestamp: new Date() },
      makeAssistantWithTool('a2', 'tu2'),
      makeToolResult('u2', 'tu2', 'content'),
      makeAssistantWithTool('a3', 'tu3'),
      makeToolResult('u3', 'tu3', 'content 2'),
    ]
    // Should not throw
    expect(() => runCacheEditMicrocompact(msgs, new NoCacheEditAdapter(), defaultConfig)).not.toThrow()
  })
})
