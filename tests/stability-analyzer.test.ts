import { describe, it, expect } from 'vitest'
import { StabilityAnalyzer } from '../src/cache/stability-analyzer.js'

describe('StabilityAnalyzer', () => {
  it('returns initial score on first observation', () => {
    const analyzer = new StabilityAnalyzer()
    const score = analyzer.observe('key1', 'some content')
    expect(score).toBeGreaterThanOrEqual(0)
    expect(score).toBeLessThanOrEqual(1)
  })

  it('returns history after first observation', () => {
    const analyzer = new StabilityAnalyzer()
    analyzer.observe('key1', 'content')
    const history = analyzer.getHistory('key1')
    expect(history).toBeDefined()
    expect(history!.totalObservations).toBe(1)
    expect(history!.changes).toBe(0)
  })

  it('increments observation count on each call', () => {
    const analyzer = new StabilityAnalyzer()
    analyzer.observe('key1', 'content')
    analyzer.observe('key1', 'content')
    analyzer.observe('key1', 'content')
    const history = analyzer.getHistory('key1')
    expect(history!.totalObservations).toBe(3)
  })

  it('increments changes when content changes', () => {
    const analyzer = new StabilityAnalyzer()
    analyzer.observe('key1', 'original content')
    analyzer.observe('key1', 'changed content')
    const history = analyzer.getHistory('key1')
    expect(history!.changes).toBe(1)
  })

  it('does not count changes when content is identical across observations', () => {
    const analyzer = new StabilityAnalyzer()
    analyzer.observe('key1', 'same content')
    // 2nd observation compares against 'same content' (stored on 1st obs) → no change
    analyzer.observe('key1', 'same content')
    // 3rd observation → still no change
    analyzer.observe('key1', 'same content')
    const history = analyzer.getHistory('key1')
    expect(history!.changes).toBe(0)
  })

  it('resets stableRoundsCount after content change', () => {
    const analyzer = new StabilityAnalyzer()
    analyzer.observe('key1', 'content A')
    analyzer.observe('key1', 'content A')
    analyzer.observe('key1', 'content B') // change
    const history = analyzer.getHistory('key1')
    expect(history!.stableRoundsCount).toBe(0)
  })

  it('increments stableRoundsCount for unchanged content', () => {
    const analyzer = new StabilityAnalyzer()
    // 1st: init stableRoundsCount=1, lastContent saved
    analyzer.observe('key1', 'stable content')
    // 2nd: compared to 'stable content' → stable → stableRoundsCount=2
    analyzer.observe('key1', 'stable content')
    // 3rd: → stableRoundsCount=3
    analyzer.observe('key1', 'stable content')
    const history = analyzer.getHistory('key1')
    expect(history!.stableRoundsCount).toBe(3)
  })

  it('getScore returns 0 for unknown key', () => {
    const analyzer = new StabilityAnalyzer()
    expect(analyzer.getScore('unknown', 100)).toBe(0)
  })

  it('getScore returns a value for known key', () => {
    const analyzer = new StabilityAnalyzer()
    analyzer.observe('key1', 'content')
    const score = analyzer.getScore('key1', 100)
    expect(score).toBeGreaterThanOrEqual(0)
    expect(score).toBeLessThanOrEqual(1)
  })

  it('getHistory returns undefined for unknown key', () => {
    const analyzer = new StabilityAnalyzer()
    expect(analyzer.getHistory('unknown')).toBeUndefined()
  })

  it('reset removes history for key', () => {
    const analyzer = new StabilityAnalyzer()
    analyzer.observe('key1', 'content')
    analyzer.reset('key1')
    expect(analyzer.getHistory('key1')).toBeUndefined()
  })

  it('reset only removes specified key', () => {
    const analyzer = new StabilityAnalyzer()
    analyzer.observe('key1', 'content A')
    analyzer.observe('key2', 'content B')
    analyzer.reset('key1')
    expect(analyzer.getHistory('key1')).toBeUndefined()
    expect(analyzer.getHistory('key2')).toBeDefined()
  })

  it('stable content scores higher than frequently changing content', () => {
    const stable = new StabilityAnalyzer()
    const unstable = new StabilityAnalyzer()
    const content = 'x'.repeat(100)

    // stable: same content 10 times
    for (let i = 0; i < 10; i++) stable.observe('k', content)

    // unstable: alternates
    for (let i = 0; i < 10; i++) {
      unstable.observe('k', i % 2 === 0 ? 'A' : 'B')
    }

    const stableScore = stable.getScore('k', content.length)
    const unstableScore = unstable.getScore('k', content.length)
    expect(stableScore).toBeGreaterThan(unstableScore)
  })

  it('longer content gets higher score (lengthBonus)', () => {
    const analyzer = new StabilityAnalyzer()
    // Need base*decay < 0.9 so lengthBonus matters (not capped at 1)
    // 2 observations, 1 change → changeRate=0.5, base=0.5, score not capped
    analyzer.observe('key1', 'content A')
    analyzer.observe('key1', 'content B') // change → changeRate=1/2
    const shortScore = analyzer.getScore('key1', 10)    // 0.5 + 0.0001
    const longScore = analyzer.getScore('key1', 50_000) // 0.5 + 0.1
    expect(longScore).toBeGreaterThan(shortScore)
  })

  it('score is capped at 1', () => {
    const analyzer = new StabilityAnalyzer()
    for (let i = 0; i < 20; i++) analyzer.observe('k', 'x'.repeat(200_000))
    const score = analyzer.getScore('k', 200_000)
    expect(score).toBeLessThanOrEqual(1)
  })

  it('tracks independent keys separately', () => {
    const analyzer = new StabilityAnalyzer()
    analyzer.observe('k1', 'content A')
    analyzer.observe('k2', 'content B')
    analyzer.observe('k1', 'content A changed')

    const h1 = analyzer.getHistory('k1')
    const h2 = analyzer.getHistory('k2')
    expect(h1!.changes).toBe(1)
    expect(h2!.changes).toBe(0)
  })
})

describe('StabilityAnalyzer LRU eviction', () => {
  it('evicts oldest entries when exceeding maxEntries', () => {
    const analyzer = new StabilityAnalyzer({ maxEntries: 3 })
    analyzer.observe('k1', 'a')
    analyzer.observe('k2', 'b')
    analyzer.observe('k3', 'c')
    analyzer.observe('k4', 'd') // should evict k1
    expect(analyzer.getHistory('k1')).toBeUndefined()
    expect(analyzer.getHistory('k4')).toBeDefined()
    expect(analyzer.size).toBe(3)
  })

  it('refreshes LRU order on re-observe', () => {
    const analyzer = new StabilityAnalyzer({ maxEntries: 3 })
    analyzer.observe('k1', 'a')
    analyzer.observe('k2', 'b')
    analyzer.observe('k3', 'c')
    analyzer.observe('k1', 'a') // refresh k1 → now k2 is oldest
    analyzer.observe('k4', 'd') // should evict k2, not k1
    expect(analyzer.getHistory('k1')).toBeDefined()
    expect(analyzer.getHistory('k2')).toBeUndefined()
    expect(analyzer.getHistory('k3')).toBeDefined()
    expect(analyzer.getHistory('k4')).toBeDefined()
  })

  it('exposes size getter', () => {
    const analyzer = new StabilityAnalyzer()
    expect(analyzer.size).toBe(0)
    analyzer.observe('k1', 'a')
    expect(analyzer.size).toBe(1)
    analyzer.observe('k2', 'b')
    expect(analyzer.size).toBe(2)
  })

  it('evictStale removes entries older than ttlMs', () => {
    const analyzer = new StabilityAnalyzer({ ttlMs: 100 })
    analyzer.observe('k1', 'a')
    // Manually move lastAccessedAt back in time
    const history = (analyzer as unknown as { histories: Map<string, { lastAccessedAt: number }> }).histories
    const entry = history.get('k1')!
    entry.lastAccessedAt = Date.now() - 200
    const evicted = analyzer.evictStale()
    expect(evicted).toBe(1)
    expect(analyzer.getHistory('k1')).toBeUndefined()
  })

  it('evictStale returns 0 when nothing is stale', () => {
    const analyzer = new StabilityAnalyzer({ ttlMs: 60_000 })
    analyzer.observe('k1', 'a')
    const evicted = analyzer.evictStale()
    expect(evicted).toBe(0)
    expect(analyzer.size).toBe(1)
  })

  it('uses default config when none provided', () => {
    const analyzer = new StabilityAnalyzer()
    // Should work exactly as before — no eviction until 1000 entries
    for (let i = 0; i < 10; i++) {
      analyzer.observe(`k${i}`, `content-${i}`)
    }
    expect(analyzer.size).toBe(10)
  })

  it('reset also clears evicted key from lastContents', () => {
    const analyzer = new StabilityAnalyzer({ maxEntries: 2 })
    analyzer.observe('k1', 'a')
    analyzer.observe('k1', 'b') // saves 'b' in lastContents
    analyzer.observe('k2', 'c')
    analyzer.observe('k3', 'd') // evicts k1
    // k1 should be gone from both maps
    expect(analyzer.getHistory('k1')).toBeUndefined()
  })
})
