import type { ContentChangeHistory } from '../types/cache.js'
import { djb2Hash } from '../utils/hash.js'

export type StabilityAnalyzerConfig = {
  /** 最大条目数，超过时按 LRU 淘汰（默认 1000） */
  maxEntries?: number | undefined
  /** TTL 毫秒数，超龄条目可被 evictStale() 清除（默认 3_600_000 = 1h） */
  ttlMs?: number | undefined
}

type InternalHistory = ContentChangeHistory & { lastAccessedAt: number }

/**
 * 内容稳定性分析器。
 *
 * 动态分析内容变化历史，输出 0-1 的稳定性评分，用于决定内容应放在哪个缓存层。
 *
 * 评分公式：
 *   base = 1 - changeRate（变化越少越稳定）
 *   decay = exp(-0.1 * roundsSinceLastChange)（最近变化过则衰减）
 *   lengthBonus = min(0.1, contentLength / 100_000)（越长的内容通常越稳定）
 *   score = min(1, base * decay + lengthBonus)
 */
export class StabilityAnalyzer {
  private histories = new Map<string, InternalHistory>()
  private lastContents = new Map<string, string>()
  private maxEntries: number
  private ttlMs: number

  constructor(config?: StabilityAnalyzerConfig) {
    this.maxEntries = config?.maxEntries ?? 1000
    this.ttlMs = config?.ttlMs ?? 3_600_000
  }

  /** 当前跟踪的条目数 */
  get size(): number {
    return this.histories.size
  }

  /**
   * 记录一次内容观察，更新变化历史。
   * @param key     内容的唯一标识符（如 'system_prompt', 'tools_schema'）
   * @param content 当前内容
   * @returns 更新后的稳定性评分（0-1）
   */
  observe(key: string, content: string): number {
    const currentHash = djb2Hash(content)
    const prev = this.histories.get(key)

    if (!prev) {
      // 首次观察
      const entry: InternalHistory = {
        key,
        totalObservations: 1,
        changes: 0,
        roundsSinceLastChange: 0,
        stableRoundsCount: 1,
        lastAccessedAt: Date.now(),
      }
      this.histories.set(key, entry)
      this.lastContents.set(key, content)
      this.evictIfNeeded()
      return this.scoreFromHistory(entry, content.length)
    }

    const changed = currentHash !== djb2Hash(this.lastContents.get(key) ?? '')
    const updated: InternalHistory = {
      key,
      totalObservations: prev.totalObservations + 1,
      changes: prev.changes + (changed ? 1 : 0),
      roundsSinceLastChange: changed ? 0 : prev.roundsSinceLastChange + 1,
      stableRoundsCount: changed ? 0 : prev.stableRoundsCount + 1,
      lastAccessedAt: Date.now(),
    }

    // 刷新 LRU 顺序：删除再重新插入（Map 按插入顺序迭代）
    this.histories.delete(key)
    this.histories.set(key, updated)

    if (changed) this.lastContents.set(key, content)

    this.evictIfNeeded()
    return this.scoreFromHistory(updated, content.length)
  }

  /** 获取当前稳定性评分（不更新历史） */
  getScore(key: string, contentLength: number): number {
    const history = this.histories.get(key)
    if (!history) return 0
    return this.scoreFromHistory(history, contentLength)
  }

  /** 获取变化历史（用于缓存层晋升决策） */
  getHistory(key: string): ContentChangeHistory | undefined {
    return this.histories.get(key)
  }

  /** 重置指定 key 的历史（会话结束时调用） */
  reset(key: string): void {
    this.histories.delete(key)
    this.lastContents.delete(key)
  }

  /**
   * 清除所有超过 ttlMs 的条目。
   * @returns 清除的条目数
   */
  evictStale(): number {
    const now = Date.now()
    let evicted = 0
    for (const [key, entry] of this.histories) {
      if (now - entry.lastAccessedAt > this.ttlMs) {
        this.histories.delete(key)
        this.lastContents.delete(key)
        evicted++
      }
    }
    return evicted
  }

  /** LRU 淘汰：超过 maxEntries 时删除最旧的条目 */
  private evictIfNeeded(): void {
    while (this.histories.size > this.maxEntries) {
      // Map 按插入顺序迭代，第一个 key 就是最旧的
      const oldestKey = this.histories.keys().next().value as string
      this.histories.delete(oldestKey)
      this.lastContents.delete(oldestKey)
    }
  }

  private scoreFromHistory(history: ContentChangeHistory, contentLength: number): number {
    if (history.totalObservations === 0) return 0
    const changeRate = history.changes / history.totalObservations
    const recencyDecay = Math.exp(-0.1 * history.roundsSinceLastChange)
    const lengthBonus = Math.min(0.1, contentLength / 100_000)
    return Math.min(1, (1 - changeRate) * recencyDecay + lengthBonus)
  }
}
