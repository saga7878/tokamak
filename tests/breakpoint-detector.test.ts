import { describe, it, expect } from 'vitest'
import { CacheBreakDetector, hashPromptState } from '../src/cache/breakpoint-detector.js'

describe('CacheBreakDetector', () => {
  it('returns null before any baseline is recorded', () => {
    const detector = new CacheBreakDetector()
    detector.recordPromptState('s1', 100, 200)
    const event = detector.checkForBreak('s1', 5000, 1000)
    expect(event).toBeNull() // 首次调用，无基线
  })

  it('returns null when drop is below absolute threshold (2000)', () => {
    const detector = new CacheBreakDetector()
    detector.recordPromptState('s1', 100, 200)
    detector.checkForBreak('s1', 10000, 1000) // 建立基线
    detector.recordPromptState('s1', 100, 200)
    const event = detector.checkForBreak('s1', 9500, 1000) // drop=500 < 2000
    expect(event).toBeNull()
  })

  it('returns null when relative drop is below 5%', () => {
    const detector = new CacheBreakDetector()
    detector.recordPromptState('s1', 100, 200)
    detector.checkForBreak('s1', 100000, 1000)
    detector.recordPromptState('s1', 100, 200)
    // drop=3000, relative=3%, < 5% → no event
    const event = detector.checkForBreak('s1', 97000, 1000)
    expect(event).toBeNull()
  })

  it('reports event when drop exceeds both thresholds', () => {
    const detector = new CacheBreakDetector()
    detector.recordPromptState('s1', 100, 200)
    detector.checkForBreak('s1', 50000, 1000) // baseline=50000
    detector.recordPromptState('s1', 100, 200)
    // drop=10000, relative=20% → both thresholds exceeded
    const event = detector.checkForBreak('s1', 40000, 1000)
    expect(event).not.toBeNull()
    expect(event!.tokenDrop).toBe(10000)
    expect(event!.relativeDrop).toBeCloseTo(0.2)
  })

  it('notifyCacheDeletion suppresses the next break event', () => {
    const detector = new CacheBreakDetector()
    detector.recordPromptState('s1', 100, 200)
    detector.checkForBreak('s1', 50000, 1000)
    detector.notifyCacheDeletion('s1')
    detector.recordPromptState('s1', 100, 200)
    // Large drop but suppressed
    const event = detector.checkForBreak('s1', 20000, 1000)
    expect(event).toBeNull()
  })

  it('notifyCacheDeletion only suppresses once', () => {
    const detector = new CacheBreakDetector()
    detector.recordPromptState('s1', 100, 200)
    detector.checkForBreak('s1', 50000, 1000)
    detector.notifyCacheDeletion('s1')
    detector.recordPromptState('s1', 100, 200)
    detector.checkForBreak('s1', 20000, 1000) // suppressed
    detector.recordPromptState('s1', 100, 200)
    // Second large drop should NOT be suppressed
    const event = detector.checkForBreak('s1', 5000, 1000)
    expect(event).not.toBeNull()
  })

  it('notifyCompaction resets baseline', () => {
    const detector = new CacheBreakDetector()
    detector.recordPromptState('s1', 100, 200)
    detector.checkForBreak('s1', 50000, 1000)
    detector.notifyCompaction('s1')
    detector.recordPromptState('s1', 100, 200)
    // After compaction, baseline is null → no event
    const event = detector.checkForBreak('s1', 5000, 1000)
    expect(event).toBeNull()
  })

  it('clearSession removes all state', () => {
    const detector = new CacheBreakDetector()
    detector.recordPromptState('s1', 100, 200)
    detector.clearSession('s1')
    expect(detector.getState('s1')).toBeUndefined()
  })

  it('tracks separate sessions independently', () => {
    const detector = new CacheBreakDetector()
    detector.recordPromptState('s1', 100, 200)
    detector.checkForBreak('s1', 50000, 1000)
    detector.recordPromptState('s2', 100, 200)
    detector.checkForBreak('s2', 50000, 1000)

    detector.notifyCacheDeletion('s1') // only s1 is suppressed

    detector.recordPromptState('s1', 100, 200)
    detector.recordPromptState('s2', 100, 200)

    expect(detector.checkForBreak('s1', 10000, 1000)).toBeNull() // suppressed
    expect(detector.checkForBreak('s2', 10000, 1000)).not.toBeNull() // not suppressed
  })
})

describe('hashPromptState', () => {
  it('returns consistent hashes for same input', () => {
    const r1 = hashPromptState('system prompt', [{ name: 'Read' }])
    const r2 = hashPromptState('system prompt', [{ name: 'Read' }])
    expect(r1.systemHash).toBe(r2.systemHash)
    expect(r1.toolsHash).toBe(r2.toolsHash)
  })

  it('returns different hashes for different inputs', () => {
    const r1 = hashPromptState('prompt A', [])
    const r2 = hashPromptState('prompt B', [])
    expect(r1.systemHash).not.toBe(r2.systemHash)
  })
})
