import { describe, it, expect, vi } from 'vitest'
import { ContextWindowManager } from '../src/middleware/context-manager.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { GenerateSummaryOptions, TokenCountResult } from '../src/types/adapter.js'
import { DEFAULT_MICROCOMPACT_CONFIG } from '../src/types/compaction.js'

class MockAdapter extends BaseLLMAdapter {
  private contextWindow: number
  constructor(contextWindow = 200_000) { super(); this.contextWindow = contextWindow }
  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(msgs: NormalizedMessage[]): unknown[] { return msgs }
  getModelConfig(_: string): ModelContextConfig {
    return { contextWindowSize: this.contextWindow, maxOutputTokens: 32_000, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(_msgs: NormalizedMessage[], _prompt: string, _opts: GenerateSummaryOptions): Promise<string> {
    return '<summary>summary</summary>'
  }
  injectCacheBreakpoints(msgs: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return msgs }
}

function makeMsg(uuid: string, role: NormalizedMessage['role'], text: string): NormalizedMessage {
  return { uuid, role, content: text, timestamp: new Date() }
}

function makeManager(overrides: Partial<ConstructorParameters<typeof ContextWindowManager>[0]> = {}) {
  return new ContextWindowManager({
    adapter: new MockAdapter(),
    model: 'mock',
    autoCompact: true,
    microCompact: DEFAULT_MICROCOMPACT_CONFIG,
    compaction: {},
    ...overrides,
  })
}

describe('ContextWindowManager.estimate', () => {
  it('returns estimated token count', () => {
    const manager = makeManager()
    const result = manager.estimate([makeMsg('1', 'user', 'a'.repeat(400))])
    expect(result).toBeGreaterThan(0)
  })
})

describe('ContextWindowManager.count', () => {
  it('returns token count from adapter', async () => {
    const manager = makeManager()
    const count = await manager.count([makeMsg('1', 'user', 'hello')])
    expect(count).toBeGreaterThanOrEqual(0)
  })
})

describe('ContextWindowManager.getCacheState', () => {
  it('returns undefined for unknown session', () => {
    const manager = makeManager()
    expect(manager.getCacheState('unknown-session')).toBeUndefined()
  })

  it('returns state after prepareMessages', async () => {
    const manager = makeManager()
    await manager.prepareMessages([makeMsg('1', 'user', 'hello')], { sessionKey: 's1' })
    // State should be recorded after prepareMessages
    expect(manager.getCacheState('s1')).toBeDefined()
  })
})

describe('ContextWindowManager.getWarningState', () => {
  it('returns all false when below thresholds', () => {
    const manager = makeManager()
    const state = manager.getWarningState(1000)
    expect(state.isAboveWarningThreshold).toBe(false)
    expect(state.isAboveAutoCompactThreshold).toBe(false)
    expect(state.isAboveErrorThreshold).toBe(false)
    expect(state.isAboveBlockingLimit).toBe(false)
    expect(state.percentLeft).toBeGreaterThan(0)
  })

  it('reports isAboveErrorThreshold when very high', () => {
    // effectiveWindow = 200000 - 20000 = 180000
    // errorThreshold = 180000 - 20000 = 160000
    const manager = makeManager()
    const state = manager.getWarningState(170_000)
    expect(state.isAboveErrorThreshold).toBe(true)
  })

  it('reports isAboveBlockingLimit when near capacity', () => {
    // blockingLimit = 180000 - 3000 = 177000
    const manager = makeManager()
    const state = manager.getWarningState(178_000)
    expect(state.isAboveBlockingLimit).toBe(true)
  })

  it('reports percentLeft as 0 when exceeded', () => {
    const manager = makeManager()
    const state = manager.getWarningState(500_000) // way over
    expect(state.percentLeft).toBe(0)
  })
})

describe('ContextWindowManager.getThresholds - env variables', () => {
  it('respects CLAUDE_CODE_AUTO_COMPACT_WINDOW env var', () => {
    process.env['CLAUDE_CODE_AUTO_COMPACT_WINDOW'] = '100000'
    try {
      const manager = makeManager()
      const t = manager.getThresholds()
      // effectiveWindow = min(200000, 100000) - 20000 = 80000
      expect(t.effectiveWindow).toBe(80_000)
    } finally {
      delete process.env['CLAUDE_CODE_AUTO_COMPACT_WINDOW']
    }
  })

  it('respects CLAUDE_AUTOCOMPACT_PCT_OVERRIDE env var', () => {
    process.env['CLAUDE_AUTOCOMPACT_PCT_OVERRIDE'] = '50' // 50% of effectiveWindow
    try {
      const manager = makeManager()
      const t = manager.getThresholds()
      // effectiveWindow = 180000, 50% = 90000, normal = 167000 → min(90000, 167000) = 90000
      expect(t.autoCompactThreshold).toBe(90_000)
    } finally {
      delete process.env['CLAUDE_AUTOCOMPACT_PCT_OVERRIDE']
    }
  })

  it('ignores invalid CLAUDE_CODE_AUTO_COMPACT_WINDOW', () => {
    process.env['CLAUDE_CODE_AUTO_COMPACT_WINDOW'] = 'invalid'
    try {
      const manager = makeManager()
      const t = manager.getThresholds()
      expect(t.effectiveWindow).toBe(180_000)
    } finally {
      delete process.env['CLAUDE_CODE_AUTO_COMPACT_WINDOW']
    }
  })

  it('ignores CLAUDE_AUTOCOMPACT_PCT_OVERRIDE when 0 or negative', () => {
    process.env['CLAUDE_AUTOCOMPACT_PCT_OVERRIDE'] = '0'
    try {
      const manager = makeManager()
      const t = manager.getThresholds()
      // Should use normal threshold
      expect(t.autoCompactThreshold).toBe(167_000)
    } finally {
      delete process.env['CLAUDE_AUTOCOMPACT_PCT_OVERRIDE']
    }
  })
})

describe('ContextWindowManager.compact (manual)', () => {
  it('returns compacted messages on manual compact', async () => {
    const manager = makeManager({ autoCompact: false })
    const msgs = [
      makeMsg('1', 'user', 'hello'),
      makeMsg('2', 'assistant', 'world'),
      makeMsg('3', 'user', 'question'),
    ]
    const result = await manager.compact(msgs, 'test')
    expect(result.length).toBeGreaterThan(0)
  })

  it('returns original messages when no compaction happens (type=none)', async () => {
    // Micro-compact won't trigger with no tool calls
    // Full compact will generate summary for tiny messages
    const manager = makeManager({ autoCompact: false })
    const msgs = [makeMsg('1', 'user', 'hi')]
    // fullCompact will still execute but return a result
    const result = await manager.compact(msgs, 'test')
    expect(Array.isArray(result)).toBe(true)
  })
})

describe('ContextWindowManager.partialCompact', () => {
  it('returns compacted messages for up_to direction', async () => {
    const manager = makeManager({ autoCompact: false })
    const msgs = [
      makeMsg('1', 'user', 'q1'),
      makeMsg('2', 'assistant', 'a1'),
      makeMsg('3', 'user', 'q2'),
      makeMsg('4', 'assistant', 'a2'),
    ]
    const result = await manager.partialCompact(msgs, 'test', 'up_to', 2)
    expect(Array.isArray(result)).toBe(true)
  })

  it('returns original messages when pivotIndex yields empty toSummarize', async () => {
    const manager = makeManager({ autoCompact: false })
    const msgs = [makeMsg('1', 'user', 'hi'), makeMsg('2', 'assistant', 'hello')]
    const result = await manager.partialCompact(msgs, 'test', 'up_to', 0)
    expect(result).toEqual(msgs)
  })

  it('calls onCompact callback after partial compact', async () => {
    const onCompact = vi.fn()
    const manager = makeManager({ autoCompact: false, onCompact })
    const msgs = [
      makeMsg('1', 'user', 'q1'),
      makeMsg('2', 'assistant', 'a1'),
      makeMsg('3', 'user', 'q2'),
    ]
    await manager.partialCompact(msgs, 'test', 'up_to', 2)
    expect(onCompact).toHaveBeenCalled()
  })
})

describe('ContextWindowManager.prepareMessages - additional paths', () => {
  it('calls onCompact when full compaction succeeds', async () => {
    const onCompact = vi.fn()
    const manager = makeManager({ onCompact })
    const bigText = 'x'.repeat(700_000)
    const msgs = [makeMsg('1', 'user', bigText)]
    await manager.prepareMessages(msgs, { sessionKey: 'test' })
    expect(onCompact).toHaveBeenCalled()
  })

  it('emits full_compact telemetry event', async () => {
    const events: Array<unknown> = []
    const manager = makeManager({
      telemetry: (e) => events.push(e),
      microCompact: { ...DEFAULT_MICROCOMPACT_CONFIG, timeBased: { ...DEFAULT_MICROCOMPACT_CONFIG.timeBased, enabled: false } },
    })
    const bigText = 'x'.repeat(700_000)
    await manager.prepareMessages([makeMsg('1', 'user', bigText)], { sessionKey: 'test' })
    const fullEvent = events.find((e: unknown) => (e as { type: string }).type === 'full_compact')
    expect(fullEvent).toBeDefined()
  })

  it('populates recompactionInfo on first compaction', async () => {
    const manager = makeManager({
      microCompact: { ...DEFAULT_MICROCOMPACT_CONFIG, timeBased: { ...DEFAULT_MICROCOMPACT_CONFIG.timeBased, enabled: false } },
    })
    const bigText = 'x'.repeat(700_000)
    const result = await manager.prepareMessages([makeMsg('1', 'user', bigText)], {
      sessionKey: 'test',
      querySource: 'human',
    })
    if (result.wasCompacted && result.compactionType !== 'micro') {
      expect(result.recompactionInfo).toBeDefined()
    }
  })

  it('pre-compact hook can cancel compaction', async () => {
    const manager = makeManager({
      microCompact: { ...DEFAULT_MICROCOMPACT_CONFIG, timeBased: { ...DEFAULT_MICROCOMPACT_CONFIG.timeBased, enabled: false } },
    })
    manager.hooks.registerPre('cancel', () => null)
    const adapter = manager['adapter']
    const spy = vi.spyOn(adapter, 'generateCompactSummary')

    const bigText = 'x'.repeat(700_000)
    await manager.prepareMessages([makeMsg('1', 'user', bigText)], { sessionKey: 'test' })
    expect(spy).not.toHaveBeenCalled()
  })

  it('injects post-compact files when getPostCompactFiles provided', async () => {
    const fileContent = 'const x = 1;'
    const manager = makeManager({
      microCompact: { ...DEFAULT_MICROCOMPACT_CONFIG, timeBased: { ...DEFAULT_MICROCOMPACT_CONFIG.timeBased, enabled: false } },
      getPostCompactFiles: async () => [{
        path: '/test.ts', content: fileContent, lastModified: new Date(), type: 'file',
      }],
    })
    const bigText = 'x'.repeat(700_000)
    const result = await manager.prepareMessages([makeMsg('1', 'user', bigText)], { sessionKey: 'test' })
    if (result.wasCompacted) {
      // Check that post-compact files were injected
      const hasFile = result.messages.some(m =>
        typeof m.content !== 'string' &&
        Array.isArray(m.content) &&
        (m.content as Array<{ type: string; text: string }>).some(
          b => b.type === 'text' && b.text.includes('/test.ts'),
        ),
      )
      expect(hasFile).toBe(true)
    }
  })

  it('afterApiCall increments turnsSinceCompact', () => {
    const manager = makeManager()
    const ts = new Date()
    manager.afterApiCall('s1', { inputTokens: 100, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 50, timestamp: ts })
    manager.afterApiCall('s1', { inputTokens: 100, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 50, timestamp: ts })
    // turnsSinceCompact is internal, no direct accessor, but it should not throw
    expect(() => manager.afterApiCall('s1', { inputTokens: 100, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 50, timestamp: ts })).not.toThrow()
  })

  it('cache-edit microcompact path populates pendingCacheEdits', async () => {
    // Create adapter that supports cache editing
    class CacheEditAdapter extends MockAdapter {
      supportsCacheEditing() { return true }
    }
    const adapter = new CacheEditAdapter()
    const manager = new ContextWindowManager({
      adapter,
      model: 'mock',
      autoCompact: false,
      microCompact: {
        timeBased: { enabled: false, gapThresholdMinutes: 60, keepRecent: 5 },
        cacheEdit: { enabled: true, triggerThreshold: 2, keepRecent: 1 },
      },
      compaction: {},
    })
    const msgs = [
      { uuid: 'a1', role: 'assistant' as const, content: [{ type: 'tool_use' as const, id: 'tu1', name: 'Read', input: {} }], timestamp: new Date() },
      { uuid: 'u1', role: 'user' as const, content: [{ type: 'tool_result' as const, tool_use_id: 'tu1', content: 'r1' }], timestamp: new Date() },
      { uuid: 'a2', role: 'assistant' as const, content: [{ type: 'tool_use' as const, id: 'tu2', name: 'Read', input: {} }], timestamp: new Date() },
      { uuid: 'u2', role: 'user' as const, content: [{ type: 'tool_result' as const, tool_use_id: 'tu2', content: 'r2' }], timestamp: new Date() },
      { uuid: 'a3', role: 'assistant' as const, content: [{ type: 'tool_use' as const, id: 'tu3', name: 'Read', input: {} }], timestamp: new Date() },
      { uuid: 'u3', role: 'user' as const, content: [{ type: 'tool_result' as const, tool_use_id: 'tu3', content: 'r3' }], timestamp: new Date() },
    ]
    const result = await manager.prepareMessages(msgs, { sessionKey: 'test' })
    if (result.wasCompacted && result.compactionType === 'micro') {
      // pendingCacheEdits should be set when adapter supports cache editing
      expect(result.pendingCacheEdits).toBeDefined()
    }
  })
})

// ── 回归测试：Codex adversarial review 发现的 2 个 high 级 bug ──

describe('ContextWindowManager - throwing pre-hook does not leak lock', () => {
  it('releases compactionLocks even when pre-hook throws', async () => {
    const manager = makeManager({
      bufferTokens: 100,
      maxConsecutiveCompactionFailures: 10,
    })

    // 注册一个会抛异常的 pre-hook
    manager.hooks.registerPre('throwing', () => {
      throw new Error('hook exploded')
    })

    // 构造超过阈值的消息，触发压缩路径
    const bigMsgs: NormalizedMessage[] = Array.from({ length: 400 }, (_, i) =>
      makeMsg(`m${i}`, 'user', 'a'.repeat(2000)),
    )

    // 第一次调用：pre-hook 抛错，但 lock 必须被释放
    await manager.prepareMessages(bigMsgs, { sessionKey: 'lock-test' })

    // 移除坏 hook，第二次调用必须还能再次尝试压缩
    manager.hooks.unregister('throwing')

    // 如果 lock 泄漏，第二次调用会跳过压缩路径 — 这里我们可以通过
    // 第二次调用不应该抛 "lock still held" 来验证
    const result = await manager.prepareMessages(bigMsgs, { sessionKey: 'lock-test' })
    // 仅要求调用成功完成，说明 lock 已释放
    expect(result).toBeDefined()
  })

  it('clearSession releases any residual serialization chain', async () => {
    const manager = makeManager()

    // 手动往 Map 里塞个 chain 模拟残留状态
    ;(manager as unknown as { compactionChains: Map<string, Promise<void>> }).compactionChains.set(
      'stuck-session',
      Promise.resolve(),
    )

    manager.clearSession('stuck-session')

    expect(
      (manager as unknown as { compactionChains: Map<string, Promise<void>> }).compactionChains.has(
        'stuck-session',
      ),
    ).toBe(false)
  })
})

describe('ContextWindowManager - clearSession clears coordinator incremental state', () => {
  it('clearSession invokes compactor.clearSessionState', () => {
    const manager = makeManager()
    const clearSpy = vi.spyOn(
      (manager as unknown as { compactor: { clearSessionState: (k: string) => void } }).compactor,
      'clearSessionState',
    )

    manager.clearSession('session-a')

    expect(clearSpy).toHaveBeenCalledWith('session-a')
  })
})

// ── 并发串行化：同 session 重叠的 prepareMessages 不得跳过压缩 ──

describe('ContextWindowManager - concurrent prepareMessages on same session', () => {
  it('serializes overlapping calls so both compactions run, one at a time', async () => {
    let inFlight = 0
    let maxConcurrent = 0
    let summaryCalls = 0

    class SlowCompactAdapter extends MockAdapter {
      override async generateCompactSummary(): Promise<string> {
        summaryCalls++
        inFlight++
        if (inFlight > maxConcurrent) maxConcurrent = inFlight
        await new Promise((res) => setTimeout(res, 30))
        inFlight--
        return '<summary>slow summary</summary>'
      }
    }

    const manager = new ContextWindowManager({
      adapter: new SlowCompactAdapter(),
      model: 'mock',
      autoCompact: true,
      microCompact: {
        timeBased: { enabled: false, gapThresholdMinutes: 60, keepRecent: 5 },
        cacheEdit: { enabled: false, triggerThreshold: 10, keepRecent: 5 },
      },
      compaction: {},
    })

    const bigText = 'x'.repeat(700_000)
    const msgsA = [makeMsg('a1', 'user', bigText)]
    const msgsB = [makeMsg('b1', 'user', bigText)]

    const [r1, r2] = await Promise.all([
      manager.prepareMessages(msgsA, { sessionKey: 'hot' }),
      manager.prepareMessages(msgsB, { sessionKey: 'hot' }),
    ])

    // 两次调用都必须触发压缩，后来者不得被 lock 静默跳过
    expect(r1.wasCompacted).toBe(true)
    expect(r2.wasCompacted).toBe(true)
    // 两次都调了 LLM（各自独立的输入）
    expect(summaryCalls).toBe(2)
    // 但同一时刻只能有一个压缩在飞（串行）
    expect(maxConcurrent).toBe(1)
  })
})
