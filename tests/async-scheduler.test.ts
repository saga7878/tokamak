import { describe, it, expect, vi } from 'vitest'
import { AsyncCompactionScheduler, DEFAULT_ASYNC_COMPACTION_CONFIG } from '../src/compaction/async-scheduler.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { TokenCountResult } from '../src/types/adapter.js'
import type { CacheScope } from '../src/types/cache.js'

class MockAdapter extends BaseLLMAdapter {
  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(msgs: NormalizedMessage[]): unknown[] { return msgs }
  getModelConfig(_: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 32_000, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(): Promise<string> { return '<summary>test summary</summary>' }
  injectCacheBreakpoints(msgs: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return msgs }
}

function makeMsg(uuid: string): NormalizedMessage {
  return { uuid, role: 'user', content: `msg-${uuid}`, timestamp: new Date() }
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

describe('AsyncCompactionScheduler', () => {
  it('scheduleCompaction creates a task', () => {
    const scheduler = new AsyncCompactionScheduler()
    const adapter = new MockAdapter()
    const messages = [makeMsg('m1'), makeMsg('m2')]

    scheduler.scheduleCompaction('session-1', messages, adapter)

    expect(scheduler.hasPendingTask('session-1')).toBe(true)
  })

  it('checkPendingResult returns null when no task', () => {
    const scheduler = new AsyncCompactionScheduler()
    const messages = [makeMsg('m1')]

    const result = scheduler.checkPendingResult('session-1', messages)

    expect(result).toBeNull()
  })

  it('checkPendingResult returns result after completion', async () => {
    const scheduler = new AsyncCompactionScheduler()
    const adapter = new MockAdapter()
    const messages = [makeMsg('m1'), makeMsg('m2')]

    scheduler.scheduleCompaction('session-1', messages, adapter)
    await wait(100)

    const result = scheduler.checkPendingResult('session-1', messages)

    expect(result).not.toBeNull()
    expect(result!.trigger).toBe('auto')
    expect(result!.newMessages.length).toBeGreaterThan(0)
  })

  it('checkPendingResult returns null when result is stale', async () => {
    const scheduler = new AsyncCompactionScheduler()
    const adapter = new MockAdapter()
    const messages = [makeMsg('m1'), makeMsg('m2'), makeMsg('m3')]

    scheduler.scheduleCompaction('session-1', messages, adapter)
    await wait(100)

    // 4 new messages exceeds staleMessageThreshold of 3
    const currentMessages = [
      makeMsg('m1'), makeMsg('m2'), makeMsg('m3'),
      makeMsg('m4'), makeMsg('m5'), makeMsg('m6'), makeMsg('m7'),
    ]
    const result = scheduler.checkPendingResult('session-1', currentMessages)

    expect(result).toBeNull()
    // Task should have been cleaned up
    expect(scheduler.getTask('session-1')).toBeUndefined()
  })

  it('cancelTask cancels running task', async () => {
    class SlowAdapter extends MockAdapter {
      async generateCompactSummary(): Promise<string> {
        await wait(500)
        return '<summary>slow summary</summary>'
      }
    }

    const scheduler = new AsyncCompactionScheduler()
    const adapter = new SlowAdapter()
    const messages = [makeMsg('m1'), makeMsg('m2')]

    scheduler.scheduleCompaction('session-1', messages, adapter)
    scheduler.cancelTask('session-1')
    await wait(100)

    // cancelTask 清理了 task（防止僵尸积累）
    const task = scheduler.getTask('session-1')
    expect(task).toBeUndefined()
    expect(scheduler.hasPendingTask('session-1')).toBe(false)
  })

  it('scheduling new task cancels previous', () => {
    const scheduler = new AsyncCompactionScheduler()
    const adapter = new MockAdapter()
    const messages1 = [makeMsg('m1')]
    const messages2 = [makeMsg('m2')]

    scheduler.scheduleCompaction('session-1', messages1, adapter)
    scheduler.scheduleCompaction('session-1', messages2, adapter)

    expect(scheduler.hasPendingTask('session-1')).toBe(true)
    // Only one task tracked for this session
    const task = scheduler.getTask('session-1')
    expect(task).toBeDefined()
    expect(task!.messageSnapshotUuids).toContain('m2')
  })

  it('hasPendingTask returns false when no task', () => {
    const scheduler = new AsyncCompactionScheduler()

    expect(scheduler.hasPendingTask('nonexistent')).toBe(false)
  })

  it('DEFAULT_ASYNC_COMPACTION_CONFIG has expected values', () => {
    expect(DEFAULT_ASYNC_COMPACTION_CONFIG.enabled).toBe(false)
    expect(DEFAULT_ASYNC_COMPACTION_CONFIG.scheduleThresholdRatio).toBe(0.7)
    expect(DEFAULT_ASYNC_COMPACTION_CONFIG.staleMessageThreshold).toBe(3)
  })

  it('handles adapter error gracefully', async () => {
    class ErrorAdapter extends MockAdapter {
      async generateCompactSummary(): Promise<string> {
        throw new Error('LLM service unavailable')
      }
    }

    const scheduler = new AsyncCompactionScheduler()
    const adapter = new ErrorAdapter()
    const messages = [makeMsg('m1'), makeMsg('m2')]

    scheduler.scheduleCompaction('session-1', messages, adapter)
    await wait(100)

    const task = scheduler.getTask('session-1')
    expect(task).toBeDefined()
    expect(task!.status).toBe('failed')
    expect(task!.error).toBe('LLM service unavailable')
  })
})
