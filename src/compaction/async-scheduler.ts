import type { NormalizedMessage } from '../types/message.js'
import type { CompactionResult, CompactPromptStrategy } from '../types/compaction.js'
import type { BaseLLMAdapter } from '../types/adapter.js'
import { fullCompact } from './full/compactor.js'
import { createUUID } from '../utils/message-helpers.js'

export type AsyncCompactionTask = {
  taskId: string
  sessionKey: string
  status: 'pending' | 'running' | 'completed' | 'cancelled' | 'failed'
  result?: CompactionResult | undefined
  error?: string | undefined
  messageSnapshotUuids: string[]
  createdAt: Date
  completedAt?: Date | undefined
}

export type AsyncCompactionConfig = {
  enabled: boolean
  scheduleThresholdRatio: number  // default 0.7
  staleMessageThreshold: number   // default 3
}

export const DEFAULT_ASYNC_COMPACTION_CONFIG: AsyncCompactionConfig = {
  enabled: false,
  scheduleThresholdRatio: 0.7,
  staleMessageThreshold: 3,
}

export class AsyncCompactionScheduler {
  private tasks = new Map<string, AsyncCompactionTask>()
  private runningPromises = new Map<string, { promise: Promise<void>; cancel: () => void }>()

  constructor(private config: AsyncCompactionConfig = DEFAULT_ASYNC_COMPACTION_CONFIG) {}

  scheduleCompaction(
    sessionKey: string,
    messages: NormalizedMessage[],
    adapter: BaseLLMAdapter,
    options?: { trigger?: 'auto' | 'manual'; promptStrategy?: CompactPromptStrategy | undefined },
  ): void {
    // If there's an existing task for this session, cancel it
    if (this.tasks.has(sessionKey)) {
      this.cancelTask(sessionKey)
    }

    const task: AsyncCompactionTask = {
      taskId: createUUID(),
      sessionKey,
      status: 'pending',
      messageSnapshotUuids: messages.map(m => m.uuid),
      createdAt: new Date(),
    }

    this.tasks.set(sessionKey, task)

    // 快照消息数组，防止调用方后续修改影响压缩
    const snapshot = [...messages]

    // Cancelled flag pattern
    let cancelled = false

    const promise = (async () => {
      task.status = 'running'

      try {
        const result = await fullCompact(snapshot, adapter, {
          trigger: options?.trigger ?? 'auto',
          promptStrategy: options?.promptStrategy,
        })

        if (cancelled) return

        task.status = 'completed'
        task.result = result
        task.completedAt = new Date()
      } catch (err) {
        if (cancelled) return

        task.status = 'failed'
        task.error = err instanceof Error ? err.message : String(err)
      }
    })()

    this.runningPromises.set(sessionKey, {
      promise,
      cancel: () => { cancelled = true },
    })
  }

  checkPendingResult(
    sessionKey: string,
    currentMessages: NormalizedMessage[],
  ): CompactionResult | null {
    const task = this.tasks.get(sessionKey)
    if (!task || task.status !== 'completed') return null

    // Check staleness: count how many UUIDs in currentMessages are NOT in messageSnapshotUuids
    const snapshotSet = new Set(task.messageSnapshotUuids)
    const newMessageCount = currentMessages.filter(m => !snapshotSet.has(m.uuid)).length

    if (newMessageCount > this.config.staleMessageThreshold) {
      // Discard stale result
      this.tasks.delete(sessionKey)
      this.runningPromises.delete(sessionKey)
      return null
    }

    // Return result and clean up
    const result = task.result!
    this.tasks.delete(sessionKey)
    this.runningPromises.delete(sessionKey)
    return result
  }

  cancelTask(sessionKey: string): void {
    const running = this.runningPromises.get(sessionKey)
    if (running) {
      running.cancel()
    }

    const task = this.tasks.get(sessionKey)
    if (task) {
      task.status = 'cancelled'
    }

    this.tasks.delete(sessionKey)
    this.runningPromises.delete(sessionKey)
  }

  hasPendingTask(sessionKey: string): boolean {
    const task = this.tasks.get(sessionKey)
    if (!task) return false
    return task.status === 'pending' || task.status === 'running'
  }

  getTask(sessionKey: string): AsyncCompactionTask | undefined {
    return this.tasks.get(sessionKey)
  }
}
