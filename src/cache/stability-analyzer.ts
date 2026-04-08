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
 *   stabilityBoost = 1 - exp(-0.1 * roundsSinceLastChange)（越久没变越稳定）
 *   lengthBonus = min(0.1, contentLength / 100_000)（越长的内容通常越稳定）
 *   score = min(1, base * stabilityBoost + lengthBonus)
 */
export class StabilityAnalyzer {
  private histories = new Map<string, InternalHistory>()
  /** 存 hash 而非原始内容，避免大字符串驻留内存 */
  private lastHashes = new Map<string, number>()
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
      this.lastHashes.set(key, currentHash)
      this.evictIfNeeded()
      return this.scoreFromHistory(entry, content.length)
    }

    const changed = currentHash !== (this.lastHashes.get(key) ?? 0)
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

    if (changed) this.lastHashes.set(key, currentHash)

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
    this.lastHashes.delete(key)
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
        this.lastHashes.delete(key)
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
      this.lastHashes.delete(oldestKey)
    }
  }

  /**
   * 评分公式（修正版）：
   *   base = 1 - changeRate     （变化越少越稳定）
   *   stabilityBoost = 1 - exp(-0.1 * roundsSinceLastChange)
   *     → 长期未变 = 接近 1（奖励稳定），刚变过 = 接近 0（惩罚不稳定）
   *   lengthBonus = min(0.1, contentLength / 100_000)
   *   score = min(1, base * stabilityBoost + lengthBonus)
   *
   * 修正前的 bug：使用 exp(-0.1 * rounds) 导致稳定 50 轮的内容评分接近 0。
   * 修正后使用 1 - exp(-0.1 * rounds)，稳定越久分数越高。
   */
  private scoreFromHistory(history: ContentChangeHistory, contentLength: number): number {
    if (history.totalObservations === 0) return 0
    const changeRate = history.changes / history.totalObservations
    // 修正：1 - exp() 而非 exp()，使长期稳定的内容得高分
    const stabilityBoost = 1 - Math.exp(-0.1 * history.roundsSinceLastChange)
    const lengthBonus = Math.min(0.1, contentLength / 100_000)
    return Math.min(1, (1 - changeRate) * stabilityBoost + lengthBonus)
  }
}
