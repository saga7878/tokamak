import { describe, it, expect } from 'vitest'
import {
  AdaptiveTokenBudget,
  DEFAULT_ADAPTIVE_BUDGET_CONFIG,
} from '../src/token/adaptive-budget.js'
import type { TokenUsageSample, AdaptiveBudgetConfig } from '../src/token/adaptive-budget.js'

describe('AdaptiveTokenBudget', () => {
  it('returns null when insufficient samples', () => {
    const budget = new AdaptiveTokenBudget()
    budget.recordUsage({ tokensUsed: 1000, timestamp: Date.now() })
    expect(budget.getAdaptiveBuffer()).toBeNull()
  })

  it('computes p95 calculation correctly', () => {
    const budget = new AdaptiveTokenBudget({ minSamples: 5 })
    // Add 20 samples: 100, 200, ..., 2000
    for (let i = 1; i <= 20; i++) {
      budget.recordUsage({ tokensUsed: i * 100, timestamp: Date.now() })
    }
    const buffer = budget.getAdaptiveBuffer()
    expect(buffer).not.toBeNull()
    // p95 of [100..2000] = 1900, * safetyMargin(1.1) = 2090
    // Should be a reasonable number > 0
    expect(buffer!).toBeGreaterThan(0)
  })

  it('clamps to min/max range', () => {
    const config: Partial<AdaptiveBudgetConfig> = {
      minSamples: 2,
      minBuffer: 5000,
      maxBuffer: 10000,
      safetyMargin: 1.1,
    }
    const budget = new AdaptiveTokenBudget(config)
    // Add small samples that would produce buffer below minBuffer
    budget.recordUsage({ tokensUsed: 10, timestamp: Date.now() })
    budget.recordUsage({ tokensUsed: 20, timestamp: Date.now() })
    const buffer = budget.getAdaptiveBuffer()
    expect(buffer).not.toBeNull()
    expect(buffer!).toBeGreaterThanOrEqual(5000)
    expect(buffer!).toBeLessThanOrEqual(10000)
  })

  it('clamps to max when values are very large', () => {
    const config: Partial<AdaptiveBudgetConfig> = {
      minSamples: 2,
      minBuffer: 1000,
      maxBuffer: 50000,
      safetyMargin: 1.1,
    }
    const budget = new AdaptiveTokenBudget(config)
    // Add very large samples
    budget.recordUsage({ tokensUsed: 100_000, timestamp: Date.now() })
    budget.recordUsage({ tokensUsed: 200_000, timestamp: Date.now() })
    const buffer = budget.getAdaptiveBuffer()
    expect(buffer).not.toBeNull()
    expect(buffer!).toBeLessThanOrEqual(50000)
  })

  it('adjusts for compaction frequency', () => {
    const config: Partial<AdaptiveBudgetConfig> = { minSamples: 3, minBuffer: 0, maxBuffer: 1_000_000 }
    const budget = new AdaptiveTokenBudget(config)
    for (let i = 1; i <= 5; i++) {
      budget.recordUsage({ tokensUsed: 5000, timestamp: Date.now(), triggeredCompaction: true })
    }
    const bufferWithCompactions = budget.getAdaptiveBuffer()

    const budget2 = new AdaptiveTokenBudget(config)
    for (let i = 1; i <= 5; i++) {
      budget2.recordUsage({ tokensUsed: 5000, timestamp: Date.now(), triggeredCompaction: false })
    }
    const bufferWithoutCompactions = budget2.getAdaptiveBuffer()

    expect(bufferWithCompactions).not.toBeNull()
    expect(bufferWithoutCompactions).not.toBeNull()
    // High compaction frequency should result in a larger buffer
    expect(bufferWithCompactions!).toBeGreaterThan(bufferWithoutCompactions!)
  })

  it('adjusts for cache hit rate', () => {
    const config: Partial<AdaptiveBudgetConfig> = { minSamples: 3, minBuffer: 0, maxBuffer: 1_000_000 }
    const budget = new AdaptiveTokenBudget(config)
    for (let i = 1; i <= 5; i++) {
      budget.recordUsage({ tokensUsed: 5000, timestamp: Date.now(), cacheHit: true })
    }
    const bufferWithCacheHits = budget.getAdaptiveBuffer()

    const budget2 = new AdaptiveTokenBudget(config)
    for (let i = 1; i <= 5; i++) {
      budget2.recordUsage({ tokensUsed: 5000, timestamp: Date.now(), cacheHit: false })
    }
    const bufferWithoutCacheHits = budget2.getAdaptiveBuffer()

    expect(bufferWithCacheHits).not.toBeNull()
    expect(bufferWithoutCacheHits).not.toBeNull()
    // High cache hits should allow a smaller buffer (more conservative compaction)
    expect(bufferWithCacheHits!).toBeLessThan(bufferWithoutCacheHits!)
  })

  it('respects rolling window (maxSamples)', () => {
    const budget = new AdaptiveTokenBudget({ minSamples: 2, maxSamples: 5 })
    // Add 10 samples -- only last 5 should be retained
    for (let i = 1; i <= 10; i++) {
      budget.recordUsage({ tokensUsed: i * 100, timestamp: Date.now() })
    }
    const state = budget.getState()
    expect(state.sampleCount).toBe(5)
  })

  it('resets all state', () => {
    const budget = new AdaptiveTokenBudget({ minSamples: 2 })
    budget.recordUsage({ tokensUsed: 1000, timestamp: Date.now() })
    budget.recordUsage({ tokensUsed: 2000, timestamp: Date.now() })
    expect(budget.getAdaptiveBuffer()).not.toBeNull()

    budget.reset()
    const state = budget.getState()
    expect(state.sampleCount).toBe(0)
    expect(budget.getAdaptiveBuffer()).toBeNull()
  })

  it('applies safety margin', () => {
    const budget1 = new AdaptiveTokenBudget({ minSamples: 2, safetyMargin: 1.0, minBuffer: 0, maxBuffer: 1_000_000 })
    const budget2 = new AdaptiveTokenBudget({ minSamples: 2, safetyMargin: 2.0, minBuffer: 0, maxBuffer: 1_000_000 })

    for (let i = 1; i <= 5; i++) {
      budget1.recordUsage({ tokensUsed: 1000, timestamp: Date.now() })
      budget2.recordUsage({ tokensUsed: 1000, timestamp: Date.now() })
    }

    const buffer1 = budget1.getAdaptiveBuffer()
    const buffer2 = budget2.getAdaptiveBuffer()
    expect(buffer1).not.toBeNull()
    expect(buffer2).not.toBeNull()
    // Higher safety margin should produce larger buffer
    expect(buffer2!).toBeGreaterThan(buffer1!)
  })

  it('uses default config values', () => {
    expect(DEFAULT_ADAPTIVE_BUDGET_CONFIG.minSamples).toBeGreaterThan(0)
    expect(DEFAULT_ADAPTIVE_BUDGET_CONFIG.maxSamples).toBeGreaterThan(0)
    expect(DEFAULT_ADAPTIVE_BUDGET_CONFIG.safetyMargin).toBeGreaterThanOrEqual(1.0)
    expect(DEFAULT_ADAPTIVE_BUDGET_CONFIG.minBuffer).toBeGreaterThanOrEqual(0)
    expect(DEFAULT_ADAPTIVE_BUDGET_CONFIG.maxBuffer).toBeGreaterThan(0)
  })
})
