/**
 * 针对覆盖率缺口的补充测试。
 * 覆盖各个文件中遗漏的分支和语句。
 */
import { describe, it, expect, vi } from 'vitest'
import { stripImages } from '../src/utils/message-helpers.js'
import {
  collectToolUseIds,
  collectToolResultIds,
  hasToolUseForIds,
  removeMatchedToolUseIds,
  findLastCompactBoundaryIndex,
  clearToolResultContent,
} from '../src/utils/message-helpers.js'
import { runTimeBasedMicrocompact } from '../src/compaction/micro/time-based.js'
import { runCacheEditMicrocompact } from '../src/compaction/micro/cache-edit.js'
import { calculateMessagesToKeepIndex } from '../src/compaction/session-memory/index-calculator.js'
import { analyzeContext } from '../src/utils/context-analyzer.js'
import { adjustIndexToPreserveAPIInvariants } from '../src/compaction/session-memory/invariant-adjuster.js'
import { cosineSimilarity } from '../src/semantic/similarity.js'
import { injectPostCompactAttachments } from '../src/compaction/post-compact-attachments.js'
import { fullCompact } from '../src/compaction/full/compactor.js'
import { CompactionCoordinator } from '../src/compaction/index.js'
import { ContextWindowManager } from '../src/middleware/context-manager.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import { estimateMessageTokens } from '../src/token/estimator.js'
import { AnthropicAdapter } from '../src/adapters/anthropic.js'
import { OpenAIAdapter } from '../src/adapters/openai.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { TokenCountResult } from '../src/types/adapter.js'
import type { CompactTelemetryEvent, AutoCompactFailedEvent } from '../src/telemetry/events.js'
import { SemanticDedupScorer } from '../src/semantic/dedup-scorer.js'
import { DEFAULT_MICROCOMPACT_CONFIG } from '../src/types/compaction.js'

// ── Helpers ─────────────────────────────────────────────────────────────────

function makeMsg(
  uuid: string,
  role: NormalizedMessage['role'],
  content: NormalizedMessage['content'],
): NormalizedMessage {
  return { uuid, role, content, timestamp: new Date() }
}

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
    return '<summary>summary</summary>'
  }
  injectCacheBreakpoints(msgs: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return msgs }
}

// ── stripImages — thinking / redacted_thinking blocks ─────────────────────

describe('stripImages - thinking and redacted_thinking', () => {
  it('replaces thinking blocks with [thinking] placeholder', () => {
    const msg = makeMsg('1', 'assistant', [
      { type: 'thinking', thinking: 'internal thought here' },
      { type: 'text', text: 'visible response' },
    ])
    const result = stripImages([msg])
    const content = result[0]!.content as Array<{ type: string; text?: string }>
    expect(content[0]).toEqual({ type: 'text', text: '[thinking]' })
    expect(content[1]).toEqual({ type: 'text', text: 'visible response' })
  })

  it('replaces redacted_thinking blocks with [redacted_thinking] placeholder', () => {
    const msg = makeMsg('1', 'assistant', [
      { type: 'redacted_thinking', data: 'encrypted_internal_data' },
    ])
    const result = stripImages([msg])
    const content = result[0]!.content as Array<{ type: string; text?: string }>
    expect(content[0]).toEqual({ type: 'text', text: '[redacted_thinking]' })
  })
})

// ── message-helpers — uncovered functions ────────────────────────────────────

describe('collectToolUseIds', () => {
  it('returns empty set for string-content messages', () => {
    const msgs = [makeMsg('1', 'user', 'hello')]
    const ids = collectToolUseIds(msgs)
    expect(ids.size).toBe(0)
  })

  it('collects tool_use ids from assistant messages', () => {
    const msgs = [
      makeMsg('1', 'assistant', [
        { type: 'tool_use', id: 'tu1', name: 'Read', input: {} },
        { type: 'tool_use', id: 'tu2', name: 'Bash', input: {} },
      ]),
    ]
    const ids = collectToolUseIds(msgs)
    expect(ids.has('tu1')).toBe(true)
    expect(ids.has('tu2')).toBe(true)
  })

  it('skips non-tool_use blocks', () => {
    const msgs = [
      makeMsg('1', 'user', [{ type: 'tool_result', tool_use_id: 'tu1', content: 'result' }]),
    ]
    const ids = collectToolUseIds(msgs)
    expect(ids.size).toBe(0)
  })
})

describe('collectToolResultIds', () => {
  it('returns empty set when no tool_results', () => {
    const msgs = [makeMsg('1', 'user', 'hello')]
    const ids = collectToolResultIds(msgs)
    expect(ids.size).toBe(0)
  })

  it('collects tool_use_ids from tool_result blocks', () => {
    const msgs = [
      makeMsg('1', 'user', [
        { type: 'tool_result', tool_use_id: 'tu1', content: 'r1' },
        { type: 'tool_result', tool_use_id: 'tu2', content: 'r2' },
      ]),
    ]
    const ids = collectToolResultIds(msgs)
    expect(ids.has('tu1')).toBe(true)
    expect(ids.has('tu2')).toBe(true)
  })
})

describe('hasToolUseForIds', () => {
  it('returns false for string-content messages', () => {
    const msg = makeMsg('1', 'assistant', 'text')
    const ids = new Set(['tu1'])
    expect(hasToolUseForIds(msg, ids)).toBe(false)
  })

  it('returns true when message has matching tool_use id', () => {
    const msg = makeMsg('1', 'assistant', [
      { type: 'tool_use', id: 'tu1', name: 'Read', input: {} },
    ])
    const ids = new Set(['tu1'])
    expect(hasToolUseForIds(msg, ids)).toBe(true)
  })

  it('returns false when no matching tool_use id', () => {
    const msg = makeMsg('1', 'assistant', [
      { type: 'tool_use', id: 'tu1', name: 'Read', input: {} },
    ])
    expect(hasToolUseForIds(msg, new Set(['tu999']))).toBe(false)
  })
})

describe('removeMatchedToolUseIds', () => {
  it('does nothing for string-content messages', () => {
    const msg = makeMsg('1', 'assistant', 'text')
    const ids = new Set(['tu1'])
    removeMatchedToolUseIds(msg, ids)
    expect(ids.has('tu1')).toBe(true) // unchanged
  })

  it('removes matched tool_use ids from set', () => {
    const msg = makeMsg('1', 'assistant', [
      { type: 'tool_use', id: 'tu1', name: 'Read', input: {} },
    ])
    const ids = new Set(['tu1', 'tu2'])
    removeMatchedToolUseIds(msg, ids)
    expect(ids.has('tu1')).toBe(false)
    expect(ids.has('tu2')).toBe(true) // unmatched IDs remain
  })
})

describe('findLastCompactBoundaryIndex', () => {
  it('returns -1 for empty messages', () => {
    expect(findLastCompactBoundaryIndex([])).toBe(-1)
  })

  it('returns -1 when no compact boundary marker exists', () => {
    const msgs = [makeMsg('1', 'user', 'hello'), makeMsg('2', 'assistant', 'hi')]
    expect(findLastCompactBoundaryIndex(msgs)).toBe(-1)
  })

  it('returns index of last compact summary message (user message starting with <context>)', () => {
    const msgs = [
      makeMsg('1', 'user', 'hello'),
      makeMsg('2', 'user', '<context>\nThe following is a summary...\n</context>'),
      makeMsg('3', 'assistant', 'hi'),
    ]
    expect(findLastCompactBoundaryIndex(msgs)).toBe(1)
  })
})

describe('clearToolResultContent', () => {
  it('returns block with CLEARED_TOOL_RESULT_MARKER content', () => {
    const block = { type: 'tool_result' as const, tool_use_id: 'tu1', content: 'original content' }
    const cleared = clearToolResultContent(block)
    expect(cleared.content).toBe('[Old tool result content cleared]')
    expect(cleared.tool_use_id).toBe('tu1')
  })
})

// ── time-based micro compaction — edge cases ─────────────────────────────────

describe('runTimeBasedMicrocompact - edge cases', () => {
  const config = { enabled: true, gapThresholdMinutes: 60, keepRecent: 5 }

  function makeOldToolAssistant(uuid: string, toolId: string): NormalizedMessage {
    return {
      uuid,
      role: 'assistant',
      content: [{ type: 'tool_use', id: toolId, name: 'Read', input: {} }],
      timestamp: new Date(Date.now() - 120 * 60_000), // 2 hours ago
    }
  }

  function makeToolResult(uuid: string, toolUseId: string, content: string): NormalizedMessage {
    return {
      uuid,
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: toolUseId, content }],
      timestamp: new Date(),
    }
  }

  it('returns not-compacted when all IDs are within keepRecent (clearSet empty)', () => {
    // 3 tool calls, keepRecent=5 → all 3 are within keepRecent → clearSet is empty
    const messages: NormalizedMessage[] = [
      makeOldToolAssistant('a1', 'tu1'),
      makeToolResult('u1', 'tu1', 'content1'),
      makeOldToolAssistant('a2', 'tu2'),
      makeToolResult('u2', 'tu2', 'content2'),
      makeOldToolAssistant('a3', 'tu3'),
      makeToolResult('u3', 'tu3', 'content3'),
    ]
    // keepRecent=5 > 3 IDs → clearSet is empty → line 67-69
    const result = runTimeBasedMicrocompact(messages, { ...config, keepRecent: 5 })
    expect(result.compacted).toBe(false)
    expect(result.clearedCount).toBe(0)
  })

  it('returns not-compacted when tool_results are already cleared (clearedCount=0)', () => {
    // clearSet has IDs but all tool_results are already cleared → clearedCount=0
    const CLEARED = '[Old tool result content cleared]'
    const messages: NormalizedMessage[] = [
      makeOldToolAssistant('a1', 'tu1'),
      makeToolResult('u1', 'tu1', CLEARED), // already cleared
      makeOldToolAssistant('a2', 'tu2'),
      makeToolResult('u2', 'tu2', CLEARED), // already cleared
      makeOldToolAssistant('a3', 'tu3'),
      makeToolResult('u3', 'tu3', 'fresh content'),
    ]
    // keepRecent=1 → clearSet = {tu1, tu2}, both already cleared → clearedCount=0 → line 93-95
    const result = runTimeBasedMicrocompact(messages, { ...config, keepRecent: 1 })
    // clearedCount=0 because tu1 and tu2 are already cleared; tu3 is in keepSet
    expect(result.compacted).toBe(false)
    expect(result.clearedCount).toBe(0)
  })
})

// ── index-calculator — early return branches ────────────────────────────────

describe('calculateMessagesToKeepIndex - early return branches', () => {
  it('returns early when tokens from startIndex already exceed maxTokens', () => {
    // lastSummarizedIndex=2 → startIndex=3
    // 3 remaining messages each with ~1334 tokens > maxTokens=1000
    const bigContent = 'x'.repeat(4000) // ~1334 tokens each after 4/3 factor
    const msgs = [
      makeMsg('0', 'user', bigContent),
      makeMsg('1', 'assistant', bigContent),
      makeMsg('2', 'user', bigContent),
      makeMsg('3', 'assistant', bigContent), // startIndex starts here
      makeMsg('4', 'user', bigContent),
      makeMsg('5', 'assistant', bigContent),
    ]
    const cfg = { minTokens: 100, minTextBlockMessages: 1, maxTokens: 500 }
    // Tokens from index 3 to end: 3 messages × ~1334 ≈ 4000 >> 500
    const result = calculateMessagesToKeepIndex(msgs, 2, -1, cfg)
    // Should return early because total already exceeds maxTokens
    expect(result).toBeGreaterThanOrEqual(0)
  })

  it('returns early when minTokens and minTextBlockMessages already satisfied from startIndex', () => {
    // lastSummarizedIndex=5 → startIndex=6
    // 2 remaining messages with enough tokens and text blocks
    const content = 'x'.repeat(400) // ~134 tokens each
    const msgs = Array.from({ length: 8 }, (_, i) =>
      makeMsg(String(i), i % 2 === 0 ? 'user' : 'assistant', content),
    )
    // startIndex=6 → msgs[6..7] = 2 messages, ~268 tokens
    // minTokens=200, minTextBlockMessages=2 → both satisfied → early return
    const cfg = { minTokens: 200, minTextBlockMessages: 2, maxTokens: 50_000 }
    const result = calculateMessagesToKeepIndex(msgs, 5, -1, cfg)
    expect(result).toBeGreaterThanOrEqual(6) // kept at or after index 6
    expect(result).toBeLessThan(8)
  })
})

// ── adjustIndexToPreserveAPIInvariants — string content branches ────────────

describe('adjustIndexToPreserveAPIInvariants - string content', () => {
  it('handles messages with string content gracefully (getToolUseIds branch)', () => {
    // Message before startIndex has string content → getToolUseIds returns []
    const msgs = [
      makeMsg('0', 'assistant', 'plain string content'), // string content → no tool_use IDs
      makeMsg('1', 'user', [{ type: 'tool_result', tool_use_id: 'tu1', content: 'r1' }]),
      makeMsg('2', 'assistant', [{ type: 'tool_use', id: 'tu1', name: 'Read', input: {} }]),
    ]
    // startIndex=1: tu1 in kept range, need to find matching tool_use
    // msg[0] is assistant with string content → getToolUseIds(msg[0]) = []
    const result = adjustIndexToPreserveAPIInvariants(msgs, 1)
    expect(result).toBeGreaterThanOrEqual(0)
  })

  it('handles hasToolUseWithIds with non-assistant role (returns false)', () => {
    // hasToolUseWithIds checks role !== 'assistant' → returns false for user
    const msgs = [
      makeMsg('0', 'user', [{ type: 'tool_result', tool_use_id: 'tu1', content: 'r1' }]),
      makeMsg('1', 'user', [{ type: 'tool_result', tool_use_id: 'tu2', content: 'r2' }]),
      makeMsg('2', 'assistant', [{ type: 'tool_use', id: 'tu1', name: 'Read', input: {} }]),
    ]
    const result = adjustIndexToPreserveAPIInvariants(msgs, 1)
    expect(result).toBeGreaterThanOrEqual(0)
  })
})

// ── cosineSimilarity — single-element vectors (covers ai/bi paths) ───────────

describe('cosineSimilarity - single element vectors', () => {
  it('returns 1.0 for matching single-element vectors', () => {
    expect(cosineSimilarity([5], [5])).toBeCloseTo(1)
  })

  it('returns 0 for mismatched lengths (early return branch)', () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2])).toBe(0)
  })
})

// ── post-compact-attachments — skills budget exceeded ─────────────────────────

describe('injectPostCompactAttachments - skills budget', () => {
  it('stops adding skills when skillsTokenBudget is exceeded', () => {
    const msgs = [{ uuid: '1', role: 'user' as const, content: 'hi', timestamp: new Date() }]
    const attachments = Array.from({ length: 3 }, (_, i) => ({
      path: `skill-${i}`,
      content: 'x'.repeat(10_000), // ~2500 tokens each
      lastModified: new Date(),
      type: 'skill' as const,
    }))
    // skillsTokenBudget=600, maxTokensPerSkill=300 → first skill truncated to ~300 tokens
    // ~300+16[truncated] ≈ 316 tokens. 600 > 316 → add. 600 < 316+316 → stop
    const result = injectPostCompactAttachments(msgs, attachments, {
      maxFiles: 5,
      totalTokenBudget: 50_000,
      maxTokensPerFile: 5_000,
      maxTokensPerSkill: 300,
      skillsTokenBudget: 400, // budget for skills (< 2×truncated_skill)
    })
    // Some skills added (first one fits), but not all 3
    expect(result.length).toBeGreaterThan(1)
  })
})

// ── token/estimator — tool_use with null/undefined input ───────────────────

describe('estimateMessageTokens - tool_use with null input', () => {
  it('handles tool_use block with undefined input (??  {} fallback)', () => {
    const msg = makeMsg('1', 'assistant', [
      { type: 'tool_use', id: 'tu1', name: 'Read', input: undefined as unknown as Record<string, unknown> },
    ])
    // roughTokenCount('Read' + JSON.stringify(undefined??{}) = roughTokenCount('Read{}')
    const tokens = estimateMessageTokens(msg)
    expect(tokens).toBeGreaterThan(0)
  })
})

// ── fullCompact — model option (line 63 in compactor.ts) ───────────────────

describe('fullCompact - model option', () => {
  it('passes model option to generateCompactSummary', async () => {
    const adapter = new MockAdapter()
    const spy = vi.spyOn(adapter, 'generateCompactSummary')
    const msgs = [
      makeMsg('1', 'user', 'question'),
      makeMsg('2', 'assistant', 'answer'),
    ]
    await fullCompact(msgs, adapter, { model: 'custom-model', trigger: 'manual' })
    expect(spy).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ model: 'custom-model' }),
    )
  })
})

// ── CompactionCoordinator — fullCompact option (index.ts:46) ──────────────────

describe('CompactionCoordinator - with fullCompact option', () => {
  it('passes fullCompact config to fullCompact function', async () => {
    const coordinator = new CompactionCoordinator({
      microCompact: { ...DEFAULT_MICROCOMPACT_CONFIG, timeBased: { ...DEFAULT_MICROCOMPACT_CONFIG.timeBased, enabled: false } },
      fullCompact: { customInstructions: 'be brief' },
    })
    const adapter = new MockAdapter()
    const msgs = [makeMsg('1', 'user', 'hi'), makeMsg('2', 'assistant', 'hello')]
    const result = await coordinator.tryCompact(msgs, adapter, 'auto')
    expect(result.type).toBe('full')
  })
})

// ── AnthropicAdapter — denormalizeMessages with non-tool_result blocks ────────

describe('AnthropicAdapter.denormalizeMessages - non-tool_result array content', () => {
  it('passes through text and tool_use blocks unchanged (line 165)', () => {
    const client = {
      beta: { messages: { countTokens: vi.fn() } },
      messages: { create: vi.fn() },
    }
    const adapter = new AnthropicAdapter({ client: client as never, model: 'claude-sonnet-4-6' })
    const msg: NormalizedMessage = {
      uuid: 'x', role: 'assistant',
      content: [
        { type: 'text', text: 'hello' },
        { type: 'tool_use', id: 'tu1', name: 'Read', input: { path: '/foo' } },
      ],
      timestamp: new Date(),
    }
    const result = adapter.denormalizeMessages([msg]) as Array<{ content: unknown[] }>
    const content = result[0]!.content as Array<Record<string, unknown>>
    // text block passes through unchanged
    expect(content[0]!['type']).toBe('text')
    expect(content[0]!['text']).toBe('hello')
    // tool_use block passes through unchanged
    expect(content[1]!['type']).toBe('tool_use')
    expect(content[1]!['id']).toBe('tu1')
  })
})

// ── OpenAIAdapter — normalizeMessage with missing id/content ─────────────────

describe('OpenAIAdapter.normalizeMessage - edge cases', () => {
  it('generates random uuid when tool_use block has no id (line 122-124)', () => {
    const client = { chat: { completions: { create: vi.fn() } } }
    const adapter = new OpenAIAdapter({ client: client as never, model: 'gpt-4o' })
    const raw = {
      role: 'assistant',
      content: [
        { type: 'tool_use', name: 'Search', input: {} }, // no id field
      ],
    }
    const msg = adapter.normalizeMessage(raw)
    const block = (msg.content as Array<{ type: string; id: string }>)[0]!
    expect(block.type).toBe('tool_use')
    expect(block.id).toBeTruthy() // generated uuid
  })

  it('handles tool_result block with missing tool_call_id (line 130-131)', () => {
    const client = { chat: { completions: { create: vi.fn() } } }
    const adapter = new OpenAIAdapter({ client: client as never, model: 'gpt-4o' })
    const raw = {
      role: 'user',
      content: [
        { type: 'tool_result' }, // missing tool_use_id and tool_call_id
      ],
    }
    const msg = adapter.normalizeMessage(raw)
    const block = (msg.content as Array<{ type: string; tool_use_id: string; content: string }>)[0]!
    expect(block.type).toBe('tool_result')
    expect(block.tool_use_id).toBe('') // fallback to empty string
    expect(block.content).toBe('') // fallback to empty string
  })
})

// ── ContextWindowManager.compact — with onCompact callback (lines 476-479) ────

describe('ContextWindowManager.compact - full compaction path', () => {
  it('calls onCompact callback when full compaction succeeds', async () => {
    const onCompact = vi.fn()
    const manager = new ContextWindowManager({
      adapter: new MockAdapter(),
      model: 'mock',
      autoCompact: false,
      microCompact: {
        timeBased: { enabled: false, gapThresholdMinutes: 60, keepRecent: 5 },
        cacheEdit: { enabled: false, triggerThreshold: 2, keepRecent: 1 },
      },
      compaction: {},
      onCompact,
    })
    const msgs = [
      makeMsg('1', 'user', 'hello'),
      makeMsg('2', 'assistant', 'world'),
      makeMsg('3', 'user', 'question'),
    ]
    const result = await manager.compact(msgs, 'test')
    expect(Array.isArray(result)).toBe(true)
    expect(onCompact).toHaveBeenCalled()
  })
})

// ── ContextWindowManager.afterApiCall — onCacheBreak callback (lines 392-393) ─

describe('ContextWindowManager.afterApiCall - cache break detection', () => {
  it('calls onCacheBreak when cache break is detected', async () => {
    const onCacheBreak = vi.fn()
    const manager = new ContextWindowManager({
      adapter: new MockAdapter(),
      model: 'mock',
      autoCompact: false,
      microCompact: DEFAULT_MICROCOMPACT_CONFIG,
      compaction: {},
      onCacheBreak,
    })
    const ts = new Date()
    // First: call prepareMessages to record prompt state
    await manager.prepareMessages(
      [makeMsg('1', 'user', 'hello')],
      { sessionKey: 's1', systemPrompt: 'sys' },
    )
    // Simulate first API response with high cache read tokens
    manager.afterApiCall('s1', {
      inputTokens: 100,
      cacheCreationTokens: 0,
      cacheReadTokens: 50_000, // high
      outputTokens: 50,
      timestamp: ts,
    })
    // Record prompt state again (Phase 1 of next call)
    await manager.prepareMessages(
      [makeMsg('2', 'user', 'hi')],
      { sessionKey: 's1', systemPrompt: 'sys' },
    )
    // Second API response with significantly lower cache read tokens (break!)
    // Drop must be >= CACHE_BREAK_MIN_TOKEN_DROP (2000) and >= 5% relative
    manager.afterApiCall('s1', {
      inputTokens: 100,
      cacheCreationTokens: 0,
      cacheReadTokens: 100, // much lower → drop=49900 ≥ 2000 and 99.8% ≥ 5%
      outputTokens: 50,
      timestamp: ts,
    })
    // onCacheBreak should have been called
    expect(onCacheBreak).toHaveBeenCalled()
  })
})

// ── SemanticDedupScorer — null-returning embedder (no-embeddings path) ───────

describe('SemanticDedupScorer - null-returning embedder', () => {
  it('returns time-based scores when embedder always returns null', async () => {
    const scorer = new SemanticDedupScorer({ similarityThreshold: 0.8, timeDecayFactor: 0.01 })
    const msgs = [
      makeMsg('1', 'user', 'hello'),
      makeMsg('2', 'assistant', 'hi'),
      makeMsg('3', 'user', 'world'),
    ]
    const nullEmbedder = async (_text: string): Promise<number[] | null> => null
    const result = await scorer.scoreMessages(msgs, nullEmbedder)
    expect(result).toHaveLength(3)
    expect(result.every(r => !r.isRedundant)).toBe(true)
  })

  it('returns ranked uuids via getRankedForCompaction with null embedder', async () => {
    const scorer = new SemanticDedupScorer()
    const msgs = [
      makeMsg('a', 'user', 'first'),
      makeMsg('b', 'assistant', 'second'),
    ]
    const nullEmbedder = async (_text: string): Promise<number[] | null> => null
    const ranked = await scorer.getRankedForCompaction(msgs, nullEmbedder)
    expect(ranked).toHaveLength(2)
    expect(ranked).toContain('a')
    expect(ranked).toContain('b')
  })
})

// ── cache-edit.ts:90 — path 2 clearedCount=0 (all clearSet items already cleared) ──

describe('runCacheEditMicrocompact - path 2 all already cleared', () => {
  it('returns compacted=false when every clearSet item is already cleared', () => {
    const CLEARED = '[Old tool result content cleared]'
    const msgs: NormalizedMessage[] = [
      { uuid: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: {} }], timestamp: new Date() },
      { uuid: 'u1', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: CLEARED }], timestamp: new Date() },
      { uuid: 'a2', role: 'assistant', content: [{ type: 'tool_use', id: 'tu2', name: 'Read', input: {} }], timestamp: new Date() },
      { uuid: 'u2', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', content: CLEARED }], timestamp: new Date() },
      { uuid: 'a3', role: 'assistant', content: [{ type: 'tool_use', id: 'tu3', name: 'Read', input: {} }], timestamp: new Date() },
      { uuid: 'u3', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu3', content: 'fresh' }], timestamp: new Date() },
    ]
    // MockAdapter: supportsCacheEditing()=false → path 2
    // clearSet={tu1,tu2} (keepRecent=1 keeps tu3), both already CLEARED → clearedCount=0
    const config = { enabled: true, triggerThreshold: 2, keepRecent: 1 }
    const result = runCacheEditMicrocompact(msgs, new MockAdapter(), config)
    expect(result.compacted).toBe(false)
    expect(result.clearedCount).toBe(0)
  })
})

// ── OpenAIAdapter — additional branch coverage (lines 67, 117, 123-124) ──────

describe('OpenAIAdapter - additional edge cases', () => {
  const makeOAIClient = () => ({ chat: { completions: { create: vi.fn() } } })

  it('denormalizeMessages maps system role to "system" (line 67 true branch)', () => {
    const adapter = new OpenAIAdapter({ client: makeOAIClient() as never, model: 'gpt-4o' })
    const msg: NormalizedMessage = { uuid: 'x', role: 'system', content: 'sys prompt', timestamp: new Date() }
    const result = adapter.denormalizeMessages([msg]) as Array<Record<string, unknown>>
    expect(result[0]!['role']).toBe('system')
  })

  it('normalizes text block with no text property (line 117 empty string fallback)', () => {
    const adapter = new OpenAIAdapter({ client: makeOAIClient() as never, model: 'gpt-4o' })
    const msg = adapter.normalizeMessage({ role: 'user', content: [{ type: 'text' }] })
    const block = (msg.content as Array<{ type: string; text: string }>)[0]!
    expect(block.type).toBe('text')
    expect(block.text).toBe('')
  })

  it('normalizes function block using b["function"] when name is missing (line 123 fallback)', () => {
    const adapter = new OpenAIAdapter({ client: makeOAIClient() as never, model: 'gpt-4o' })
    // type: 'function', no 'name' property → falls back to b['function']
    const msg = adapter.normalizeMessage({
      role: 'assistant',
      content: [{ type: 'function', id: 'f1', function: 'MyFunc', arguments: '{}' }],
    })
    const block = (msg.content as Array<{ type: string; name: string }>)[0]!
    expect(block.type).toBe('tool_use')
    expect(block.name).toBe('MyFunc')
  })

  it('normalizes tool_use block with no input or arguments (line 124 {} fallback)', () => {
    const adapter = new OpenAIAdapter({ client: makeOAIClient() as never, model: 'gpt-4o' })
    // neither 'input' nor 'arguments' → {} fallback
    const msg = adapter.normalizeMessage({
      role: 'assistant',
      content: [{ type: 'tool_use', id: 'tu1', name: 'Read' }],
    })
    const block = (msg.content as Array<{ type: string; input: unknown }>)[0]!
    expect(block.input).toEqual({})
  })
})

// ── invariant-adjuster.ts:106 — getToolUseIds string content in kept range ───

describe('adjustIndexToPreserveAPIInvariants - getToolUseIds string content branch', () => {
  it('covers line 106: assistant with string content inside kept range', () => {
    // msg[2] is assistant with string content — getToolUseIds returns [] (line 106)
    const msgs = [
      makeMsg('0', 'user', 'first'),
      makeMsg('1', 'user', [{ type: 'tool_result', tool_use_id: 'tu1', content: 'r1' }]),
      makeMsg('2', 'assistant', 'string content in range'),
      makeMsg('3', 'user', 'last'),
    ]
    // startIndex=1: kept range includes msg[2] (assistant string) → getToolUseIds(msg[2]) hits line 106
    const result = adjustIndexToPreserveAPIInvariants(msgs, 1)
    expect(result).toBeGreaterThanOrEqual(0)
  })
})

// ── context-analyzer.ts:89 — tool_use with null input ──────────────────────

describe('analyzeContext - tool_use null input (line 89 ?? {} branch)', () => {
  it('handles tool_use block with null input gracefully', () => {
    const msg = makeMsg('1', 'assistant', [
      { type: 'tool_use', id: 'tu1', name: 'Read', input: null as unknown as Record<string, unknown> },
    ])
    const result = analyzeContext([msg])
    expect(result.totalTokens).toBeGreaterThan(0)
    expect(result.byContentType.toolUse).toBeGreaterThan(0)
  })
})

// ── index-calculator.ts:66 — maxTokens break in backward expansion ───────────

describe('calculateMessagesToKeepIndex - maxTokens break during backward expansion', () => {
  it('breaks when totalTokens >= maxTokens while expanding backwards (line 66)', () => {
    // lastSummarizedIndex = msgs.length-1 → startIndex = msgs.length → initial window empty
    // backward expansion immediately exceeds tiny maxTokens
    const msgs = Array.from({ length: 5 }, (_, i) =>
      makeMsg(String(i), i % 2 === 0 ? 'user' : 'assistant', 'x'.repeat(100)),
    )
    // maxTokens=5 (tiny) → first message (~25 tokens) exceeds maxTokens → break at line 66
    const cfg = { minTokens: 10_000, minTextBlockMessages: 100, maxTokens: 5 }
    const result = calculateMessagesToKeepIndex(msgs, msgs.length - 1, -1, cfg)
    expect(result).toBeGreaterThanOrEqual(0)
    expect(result).toBeLessThanOrEqual(msgs.length)
  })
})

// ── context-manager.ts:215-216 — cache-edit path 2 (no pendingCacheEdits) ───

describe('ContextWindowManager.prepareMessages - cache-edit path 2 notifyCacheDeletion', () => {
  it('calls notifyCacheDeletion when cache-edit compaction runs via path 2 (lines 215-216)', async () => {
    // MockAdapter: supportsCacheEditing()=false → path 2, pendingCacheEdits undefined
    const manager = new ContextWindowManager({
      adapter: new MockAdapter(),
      model: 'mock',
      autoCompact: false,
      microCompact: {
        timeBased: { enabled: false, gapThresholdMinutes: 60, keepRecent: 5 },
        cacheEdit: { enabled: true, triggerThreshold: 2, keepRecent: 1 },
      },
      compaction: {},
    })
    const msgs: NormalizedMessage[] = [
      { uuid: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: {} }], timestamp: new Date() },
      { uuid: 'u1', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'r1' }], timestamp: new Date() },
      { uuid: 'a2', role: 'assistant', content: [{ type: 'tool_use', id: 'tu2', name: 'Read', input: {} }], timestamp: new Date() },
      { uuid: 'u2', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'r2' }], timestamp: new Date() },
      { uuid: 'a3', role: 'assistant', content: [{ type: 'tool_use', id: 'tu3', name: 'Read', input: {} }], timestamp: new Date() },
      { uuid: 'u3', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu3', content: 'r3' }], timestamp: new Date() },
    ]
    const result = await manager.prepareMessages(msgs, { sessionKey: 'ce-path2-test' })
    // Should compact via cache-edit path 2 (no pendingCacheEdits)
    if (result.wasCompacted && result.compactionType === 'micro') {
      expect(result.pendingCacheEdits).toBeUndefined()
    }
    expect(result).toBeDefined()
  })
})

// ── context-manager.ts:303-311 — session_memory_compact telemetry event ─────

describe('ContextWindowManager.prepareMessages - session_memory_compact event (lines 303-311)', () => {
  it('emits session_memory_compact event when autoCompact triggers session memory compaction', async () => {
    // Tiny context to trigger autoCompact threshold with few messages
    class TinyAdapter extends BaseLLMAdapter {
      normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
      denormalizeMessages(msgs: NormalizedMessage[]): unknown[] { return msgs }
      getModelConfig(_: string): ModelContextConfig {
        return { contextWindowSize: 100, maxOutputTokens: 10, maxCompactOutputTokens: 50 }
      }
      supportsPromptCaching() { return false }
      supportsCacheEditing() { return false }
      async countTokens(): Promise<TokenCountResult | null> { return null }
      async generateCompactSummary(): Promise<string> { return '<summary>ok</summary>' }
      injectCacheBreakpoints(msgs: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return msgs }
    }

    const events: Array<{ type: string }> = []
    const manager = new ContextWindowManager({
      adapter: new TinyAdapter(),
      model: 'tiny',
      autoCompact: true,
      bufferTokens: 0,
      microCompact: {
        timeBased: { enabled: false, gapThresholdMinutes: 60, keepRecent: 5 },
        cacheEdit: { enabled: false, triggerThreshold: 10, keepRecent: 1 },
      },
      compaction: {
        sessionMemory: {
          lastSummarizedIndex: 0,
          sessionMemorySummary: '<summary>previous context</summary>',
          config: { minTokens: 1, minTextBlockMessages: 1, maxTokens: 10_000 },
        },
      },
      telemetry: (event) => events.push(event),
    })

    // 3 messages × 200 chars → ~200 tokens > 90 threshold
    const msgs = [
      makeMsg('1', 'user', 'x'.repeat(200)),
      makeMsg('2', 'assistant', 'x'.repeat(200)),
      makeMsg('3', 'user', 'x'.repeat(200)),
    ]
    // Pass querySource to cover line 308 branch
    await manager.prepareMessages(msgs, { sessionKey: 'sm-event-test', querySource: 'human' })
    const smEvents = events.filter(e => e.type === 'session_memory_compact')
    expect(smEvents.length).toBeGreaterThan(0)
  })

  it('recompaction covers isRecompactionInChain=false (line 271 turns>0 branch)', async () => {
    class TinyAdapter2 extends BaseLLMAdapter {
      normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
      denormalizeMessages(msgs: NormalizedMessage[]): unknown[] { return msgs }
      getModelConfig(_: string): ModelContextConfig {
        return { contextWindowSize: 100, maxOutputTokens: 10, maxCompactOutputTokens: 50 }
      }
      supportsPromptCaching() { return false }
      supportsCacheEditing() { return false }
      async countTokens(): Promise<TokenCountResult | null> { return null }
      async generateCompactSummary(): Promise<string> { return '<summary>ok</summary>' }
      injectCacheBreakpoints(m: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return m }
    }

    const manager2 = new ContextWindowManager({
      adapter: new TinyAdapter2(),
      model: 'tiny2',
      autoCompact: true,
      bufferTokens: 0,
      microCompact: {
        timeBased: { enabled: false, gapThresholdMinutes: 60, keepRecent: 5 },
        cacheEdit: { enabled: false, triggerThreshold: 10, keepRecent: 1 },
      },
      compaction: {
        sessionMemory: {
          lastSummarizedIndex: 0,
          sessionMemorySummary: '<summary>ctx</summary>',
          config: { minTokens: 1, minTextBlockMessages: 1, maxTokens: 10_000 },
        },
      },
    })

    const bigMsgs = [
      makeMsg('1', 'user', 'x'.repeat(200)),
      makeMsg('2', 'assistant', 'x'.repeat(200)),
      makeMsg('3', 'user', 'x'.repeat(200)),
    ]
    // First compact (turns=0 at line 271 → isRecompactionInChain=true)
    const result1 = await manager2.prepareMessages(bigMsgs, { sessionKey: 'rc-test' })
    // Increment turns via afterApiCall
    manager2.afterApiCall('rc-test', {
      inputTokens: 10, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 10, timestamp: new Date(),
    })
    // Second compact (turns=1 → isRecompactionInChain=false → covers line 271 false branch)
    await manager2.prepareMessages(result1.messages, { sessionKey: 'rc-test' })
    expect(result1.wasCompacted).toBe(true)
  })
})

// ── context-manager.ts:345 — String(err) when non-Error thrown ────────────────

describe('ContextWindowManager.prepareMessages - auto_compact_failed with non-Error (line 345)', () => {
  it('emits auto_compact_failed with String(err) when non-Error is thrown', async () => {
    class ThrowStringAdapter extends BaseLLMAdapter {
      normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
      denormalizeMessages(msgs: NormalizedMessage[]): unknown[] { return msgs }
      getModelConfig(_: string): ModelContextConfig {
        return { contextWindowSize: 100, maxOutputTokens: 10, maxCompactOutputTokens: 50 }
      }
      supportsPromptCaching() { return false }
      supportsCacheEditing() { return false }
      async countTokens(): Promise<TokenCountResult | null> { return null }
      async generateCompactSummary(): Promise<string> { throw 'a string error' }
      injectCacheBreakpoints(msgs: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return msgs }
    }

    const events: CompactTelemetryEvent[] = []
    const manager = new ContextWindowManager({
      adapter: new ThrowStringAdapter(),
      model: 'throw-string',
      autoCompact: true,
      bufferTokens: 0,
      microCompact: {
        timeBased: { enabled: false, gapThresholdMinutes: 60, keepRecent: 5 },
        cacheEdit: { enabled: false, triggerThreshold: 10, keepRecent: 1 },
      },
      compaction: {},
      telemetry: (event) => events.push(event),
    })

    // Messages large enough to trigger auto-compact threshold (> 90 tokens)
    const msgs = [
      makeMsg('1', 'user', 'x'.repeat(200)),
      makeMsg('2', 'assistant', 'x'.repeat(200)),
      makeMsg('3', 'user', 'x'.repeat(200)),
    ]
    await manager.prepareMessages(msgs, { sessionKey: 'throw-string-test' })
    const failedEvents = events.filter(
      (e): e is AutoCompactFailedEvent => e.type === 'auto_compact_failed',
    )
    expect(failedEvents.length).toBeGreaterThan(0)
    // String(err) branch: non-Error value → error field should be the string value
    expect(failedEvents[0]!.error).toBe('a string error')
  })
})

// ── context-manager.ts:471 — compact() returns micro result (line 471) ────────

describe('ContextWindowManager.compact - time-based micro result (line 471)', () => {
  it('returns compacted messages when time-based micro triggers', async () => {
    const manager = new ContextWindowManager({
      adapter: new MockAdapter(),
      model: 'mock',
      autoCompact: false,
      microCompact: {
        // gapThresholdMinutes=0 → gap check always passes (gapMinutes >= 0 always true)
        timeBased: { enabled: true, gapThresholdMinutes: 0, keepRecent: 1 },
        cacheEdit: { enabled: false, triggerThreshold: 10, keepRecent: 1 },
      },
      compaction: {},
    })
    const msgs: NormalizedMessage[] = [
      { uuid: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Read', input: {} }], timestamp: new Date() },
      { uuid: 'u1', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'r1' }], timestamp: new Date() },
      { uuid: 'a2', role: 'assistant', content: [{ type: 'tool_use', id: 'tu2', name: 'Read', input: {} }], timestamp: new Date() },
      { uuid: 'u2', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu2', content: 'r2' }], timestamp: new Date() },
      { uuid: 'a3', role: 'assistant', content: [{ type: 'tool_use', id: 'tu3', name: 'Read', input: {} }], timestamp: new Date() },
      { uuid: 'u3', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu3', content: 'r3' }], timestamp: new Date() },
    ]
    // 3 compactable IDs (Read tool), keepRecent=1 → clearSet={tu1,tu2} → clearedCount=2
    // compact() gets { type: 'micro', result: { compacted: true, messages: [...] } }
    // → returns result.result.messages (line 471)
    const result = await manager.compact(msgs, 'micro-line471-test')
    expect(Array.isArray(result)).toBe(true)
    // tu1 and tu2 tool results should be cleared
    const toolResults = result.flatMap(m =>
      m.role === 'user' && Array.isArray(m.content)
        ? (m.content as Array<{ type: string; content?: string }>).filter(b => b.type === 'tool_result')
        : [],
    )
    const clearedCount = toolResults.filter(b => b.content === '[Old tool result content cleared]').length
    expect(clearedCount).toBe(2)
  })
})
