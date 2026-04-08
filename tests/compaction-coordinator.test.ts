import { describe, it, expect, vi } from 'vitest'
import { CompactionCoordinator } from '../src/compaction/index.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { TokenCountResult } from '../src/types/adapter.js'
import { DEFAULT_MICROCOMPACT_CONFIG } from '../src/types/compaction.js'
import type { CompactPromptStrategy, CompactionCoordinatorConfig as CoordConfig } from '../src/compaction/index.js'

class MockAdapter extends BaseLLMAdapter {
  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(msgs: NormalizedMessage[]): unknown[] { return msgs }
  getModelConfig(_: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 32_000, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(_msgs: NormalizedMessage[]): Promise<string> { return '<summary>full compact result</summary>' }
  injectCacheBreakpoints(msgs: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return msgs }
}

// Capturing variant of MockAdapter — records the prompt argument of
// generateCompactSummary. Used by promptStrategy resolution tests.
class CapturingMockAdapter extends BaseLLMAdapter {
  lastPrompt: string | null = null

  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(m: NormalizedMessage[]): unknown[] { return m }
  getModelConfig(_: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 32_000, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(
    _msgs: NormalizedMessage[],
    prompt: string,
    _opts: { maxOutputTokens: number; model?: string },
  ): Promise<string> {
    this.lastPrompt = prompt
    return '<summary>captured</summary>'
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

function makeAssistantWithTool(uuid: string, toolId: string, minsAgo = 120): NormalizedMessage {
  return {
    uuid, role: 'assistant',
    content: [{ type: 'tool_use', id: toolId, name: 'Read', input: {} }],
    timestamp: new Date(Date.now() - minsAgo * 60_000),
  }
}

function makeToolResult(uuid: string, toolUseId: string): NormalizedMessage {
  return {
    uuid, role: 'user',
    content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'result' }],
    timestamp: new Date(),
  }
}

describe('CompactionCoordinator', () => {
  describe('constructor', () => {
    it('uses default microCompact config when not provided', () => {
      const coord = new CompactionCoordinator()
      // Should not throw
      expect(coord).toBeDefined()
    })

    it('merges provided config with defaults', () => {
      const coord = new CompactionCoordinator({
        microCompact: { ...DEFAULT_MICROCOMPACT_CONFIG, timeBased: { ...DEFAULT_MICROCOMPACT_CONFIG.timeBased, enabled: false } },
      })
      expect(coord).toBeDefined()
    })
  })

  describe('tryCompact', () => {
    it('returns type=micro when time-based microcompact triggers', async () => {
      const coord = new CompactionCoordinator({
        microCompact: {
          timeBased: { enabled: true, gapThresholdMinutes: 1, keepRecent: 1 },
          cacheEdit: { enabled: false, triggerThreshold: 10, keepRecent: 5 },
        },
      })
      const msgs = [
        makeAssistantWithTool('a1', 'tu1'),
        makeToolResult('u1', 'tu1'),
        makeAssistantWithTool('a2', 'tu2'),
        makeToolResult('u2', 'tu2'),
        makeAssistantWithTool('a3', 'tu3'),
        makeToolResult('u3', 'tu3'),
      ]
      const result = await coord.tryCompact(msgs, new MockAdapter())
      expect(result.type).toBe('micro')
    })

    it('falls through to full compact when microcompact does not trigger', async () => {
      const coord = new CompactionCoordinator({
        microCompact: {
          timeBased: { enabled: false, gapThresholdMinutes: 60, keepRecent: 5 },
          cacheEdit: { enabled: false, triggerThreshold: 10, keepRecent: 5 },
        },
      })
      const msgs = makeConversation(3)
      const result = await coord.tryCompact(msgs, new MockAdapter())
      expect(result.type).toBe('full')
    })

    it('uses session memory compaction when configured', async () => {
      const coord = new CompactionCoordinator({
        microCompact: {
          timeBased: { enabled: false, gapThresholdMinutes: 60, keepRecent: 5 },
          cacheEdit: { enabled: false, triggerThreshold: 10, keepRecent: 5 },
        },
        sessionMemory: {
          lastSummarizedIndex: -1,
          sessionMemorySummary: 'previous session memory',
          config: { minTokens: 5, minTextBlockMessages: 1, maxTokens: 100 },
        },
      })
      const msgs = Array.from({ length: 10 }, (_, i) =>
        makeMsg(String(i), i % 2 === 0 ? 'user' : 'assistant', 'x'.repeat(50)),
      )
      const result = await coord.tryCompact(msgs, new MockAdapter())
      // Should use session_memory if keepIndex > 0, else fall to full
      expect(['session_memory', 'full']).toContain(result.type)
    })

    it('uses manual trigger when specified', async () => {
      const coord = new CompactionCoordinator({
        microCompact: {
          timeBased: { enabled: false, gapThresholdMinutes: 60, keepRecent: 5 },
          cacheEdit: { enabled: false, triggerThreshold: 10, keepRecent: 5 },
        },
      })
      const adapter = new MockAdapter()
      const spy = vi.spyOn(adapter, 'generateCompactSummary')
      await coord.tryCompact(makeConversation(3), adapter, 'manual')
      // full compact should have been called
      expect(spy).toHaveBeenCalled()
    })
  })

  describe('tryPartialCompact', () => {
    it('returns type=partial with result', async () => {
      const coord = new CompactionCoordinator()
      const msgs = makeConversation(4)
      const result = await coord.tryPartialCompact(msgs, new MockAdapter(), {
        direction: 'up_to',
        pivotIndex: 4,
      })
      expect(result.type).toBe('partial')
      if (result.type === 'partial') {
        expect(result.result.newMessages.length).toBeGreaterThan(0)
      }
    })

    it('handles direction=from', async () => {
      const coord = new CompactionCoordinator()
      const msgs = makeConversation(4)
      const result = await coord.tryPartialCompact(msgs, new MockAdapter(), {
        direction: 'from',
        pivotIndex: 2,
      })
      expect(result.type).toBe('partial')
    })
  })

  // ── 回归：enableIncrementalCompact + messagesToKeepCount > 0 不得丢失前一轮保留的尾部 ──
  describe('incremental compact preserves prior kept tail', () => {
    it('does not drop previously kept messages across successive incremental compacts', async () => {
      // 自定义 adapter，记录每次压缩时传给 LLM 的消息
      const seen: NormalizedMessage[][] = []
      class RecordingAdapter extends MockAdapter {
        override async generateCompactSummary(
          msgs: NormalizedMessage[],
        ): Promise<string> {
          seen.push(msgs)
          return '<summary>S</summary>'
        }
      }

      const coord = new CompactionCoordinator({
        microCompact: {
          timeBased: { enabled: false, gapThresholdMinutes: 60, keepRecent: 5 },
          cacheEdit: { enabled: false, triggerThreshold: 10, keepRecent: 5 },
        },
        enableIncrementalCompact: true,
        fullCompact: { messagesToKeepCount: 2 },
      })

      const adapter = new RecordingAdapter()

      // 第一轮：对 m1..m6 做全量压缩，保留尾部 m5、m6
      const first = [
        makeMsg('m1', 'user', 'old 1'),
        makeMsg('m2', 'assistant', 'old 2'),
        makeMsg('m3', 'user', 'old 3'),
        makeMsg('m4', 'assistant', 'old 4'),
        makeMsg('m5', 'user', 'keep 5'),
        makeMsg('m6', 'assistant', 'keep 6'),
      ]
      const r1 = await coord.tryCompact(first, adapter, 'auto')
      expect(r1.type).toBe('full')
      if (r1.type !== 'full') return
      // 结构校验：[summary, m5, m6]
      expect(r1.result.newMessages.length).toBe(3)
      expect(r1.result.newMessages[1]?.uuid).toBe('m5')
      expect(r1.result.newMessages[2]?.uuid).toBe('m6')

      // 调用方把新消息追加到上一轮输出后面
      const afterFirst = r1.result.newMessages
      const second = [
        ...afterFirst,
        makeMsg('m7', 'user', 'new 7'),
        makeMsg('m8', 'assistant', 'new 8'),
      ]

      // 第二轮：应该走增量路径
      const r2 = await coord.tryCompact(second, adapter, 'auto')
      expect(r2.type).toBe('full')
      if (r2.type !== 'full') return

      // 第二轮喂给 LLM 的消息，必须包含前一轮保留的尾部 m5，
      // 否则 m5 的内容会永远丢失
      const secondBatch = seen[1]!
      const summarizedUuids = secondBatch.map((m) => m.uuid)
      expect(summarizedUuids).toContain('m5')
    })
  })

  describe('tryMicroCompact', () => {
    it('returns result from time-based microcompact', () => {
      const coord = new CompactionCoordinator({
        microCompact: {
          timeBased: { enabled: true, gapThresholdMinutes: 1, keepRecent: 1 },
          cacheEdit: { enabled: false, triggerThreshold: 10, keepRecent: 5 },
        },
      })
      const msgs = [
        makeAssistantWithTool('a1', 'tu1'),
        makeToolResult('u1', 'tu1'),
        makeAssistantWithTool('a2', 'tu2'),
        makeToolResult('u2', 'tu2'),
        makeAssistantWithTool('a3', 'tu3'),
        makeToolResult('u3', 'tu3'),
      ]
      const result = coord.tryMicroCompact(msgs)
      expect(result.compacted).toBe(true)
    })

    it('returns compacted=false when time-based disabled', () => {
      const coord = new CompactionCoordinator({
        microCompact: {
          timeBased: { enabled: false, gapThresholdMinutes: 60, keepRecent: 5 },
          cacheEdit: { enabled: false, triggerThreshold: 10, keepRecent: 5 },
        },
      })
      const result = coord.tryMicroCompact(makeConversation(2))
      expect(result.compacted).toBe(false)
    })
  })
})

describe('CompactionCoordinator.promptStrategy default forwarding', () => {
  const SENTINEL_STRATEGY: CompactPromptStrategy = {
    name: 'coord-sentinel',
    buildFull: () => 'COORD_FULL',
    buildPartial: () => 'COORD_PARTIAL',
    buildIncremental: () => 'COORD_INCREMENTAL',
  }

  const PER_CALL_STRATEGY: CompactPromptStrategy = {
    name: 'per-call',
    buildFull: () => 'PER_CALL_FULL',
    buildPartial: () => 'PER_CALL_PARTIAL',
    buildIncremental: () => 'PER_CALL_INCREMENTAL',
  }

  it('top-level config.promptStrategy is injected into fullCompact via tryCompact', async () => {
    const adapter = new CapturingMockAdapter()
    const coordinator = new CompactionCoordinator({
      microCompact: DEFAULT_MICROCOMPACT_CONFIG,
      promptStrategy: SENTINEL_STRATEGY,
    })
    // Skip micro to force fullCompact (4th positional arg `skipMicro = true`)
    const result = await coordinator.tryCompact(makeConversation(6), adapter, 'auto', true)
    expect(result.type).toBe('full')
    expect(adapter.lastPrompt).toBe('COORD_FULL')
  })

  it('tryPartialCompact uses coordinator default when options.promptStrategy is absent', async () => {
    const adapter = new CapturingMockAdapter()
    const coordinator = new CompactionCoordinator({
      microCompact: DEFAULT_MICROCOMPACT_CONFIG,
      promptStrategy: SENTINEL_STRATEGY,
    })
    await coordinator.tryPartialCompact(makeConversation(4), adapter, {
      direction: 'up_to',
      pivotIndex: 2,
      trigger: 'manual',
    })
    expect(adapter.lastPrompt).toBe('COORD_PARTIAL')
  })

  it('tryPartialCompact: per-call options.promptStrategy overrides coordinator default', async () => {
    const adapter = new CapturingMockAdapter()
    const coordinator = new CompactionCoordinator({
      microCompact: DEFAULT_MICROCOMPACT_CONFIG,
      promptStrategy: SENTINEL_STRATEGY,
    })
    await coordinator.tryPartialCompact(makeConversation(4), adapter, {
      direction: 'up_to',
      pivotIndex: 2,
      trigger: 'manual',
      promptStrategy: PER_CALL_STRATEGY,
    })
    expect(adapter.lastPrompt).toBe('PER_CALL_PARTIAL')
  })

  it('type-level lock: compaction.fullCompact.promptStrategy is a TS error (Finding 1)', () => {
    // This test has no runtime assertions — its value is the `@ts-expect-error`
    // directive below. If the Omit lock in CompactionCoordinatorConfig is
    // removed or weakened, the directive will become unused and TypeScript
    // will fail compilation with "Unused '@ts-expect-error' directive".
    //
    // Spec §5.2 "type-level lock test".

    // @ts-expect-error — promptStrategy must NOT be settable under fullCompact sub-config
    const bad: CoordConfig = {
      microCompact: DEFAULT_MICROCOMPACT_CONFIG,
      fullCompact: { promptStrategy: SENTINEL_STRATEGY },
    }
    void bad  // silence unused-variable lint
    expect(true).toBe(true)
  })
})
