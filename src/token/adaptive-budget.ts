export type TokenUsageSample = {
  tokensUsed: number
  timestamp: number
  triggeredCompaction?: boolean
  cacheHit?: boolean
}

export type AdaptiveBudgetConfig = {
  /** Minimum number of samples before adaptive buffer is computed */
  minSamples: number
  /** Maximum number of samples to retain (rolling window) */
  maxSamples: number
  /** Percentile to use for buffer computation (0-1) */
  percentile: number
  /** Safety margin multiplier applied to the percentile value */
  safetyMargin: number
  /** Minimum buffer value (clamp floor) */
  minBuffer: number
  /** Maximum buffer value (clamp ceiling) */
  maxBuffer: number
  /** Multiplier applied when compaction frequency is high */
  compactionFrequencyMultiplier: number
  /** Discount applied when cache hit rate is high */
  cacheHitDiscount: number
}

export const DEFAULT_ADAPTIVE_BUDGET_CONFIG: AdaptiveBudgetConfig = {
  minSamples: 10,
  maxSamples: 100,
  percentile: 0.95,
  safetyMargin: 1.1,
  minBuffer: 2000,
  maxBuffer: 100_000,
  compactionFrequencyMultiplier: 1.2,
  cacheHitDiscount: 0.9,
}

export type AdaptiveBudgetState = {
  sampleCount: number
  averageUsage: number
  p95Usage: number
  compactionRate: number
  cacheHitRate: number
}

export class AdaptiveTokenBudget {
  private config: AdaptiveBudgetConfig
  private samples: TokenUsageSample[] = []

  constructor(config: Partial<AdaptiveBudgetConfig> = {}) {
    this.config = { ...DEFAULT_ADAPTIVE_BUDGET_CONFIG, ...config }
  }

  recordUsage(sample: TokenUsageSample): void {
    this.samples.push(sample)
    if (this.samples.length > this.config.maxSamples) {
      this.samples = this.samples.slice(this.samples.length - this.config.maxSamples)
    }
  }

  getAdaptiveBuffer(): number | null {
    if (this.samples.length < this.config.minSamples) {
      return null
    }

    const values = this.samples.map(s => s.tokensUsed)
    const p95 = computePercentile(values, this.config.percentile)

    let buffer = p95 * this.config.safetyMargin

    // Adjust for compaction frequency
    const compactionRate = this.getCompactionRate()
    if (compactionRate > 0.5) {
      buffer *= this.config.compactionFrequencyMultiplier
    }

    // Adjust for cache hit rate
    const cacheHitRate = this.getCacheHitRate()
    if (cacheHitRate > 0.5) {
      buffer *= this.config.cacheHitDiscount
    }

    // Clamp to [min, max]
    buffer = Math.max(this.config.minBuffer, Math.min(this.config.maxBuffer, buffer))

    return Math.round(buffer)
  }

  getState(): AdaptiveBudgetState {
    const values = this.samples.map(s => s.tokensUsed)
    const avg = values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : 0
    const p95 = values.length > 0 ? computePercentile(values, this.config.percentile) : 0

    return {
      sampleCount: this.samples.length,
      averageUsage: avg,
      p95Usage: p95,
      compactionRate: this.getCompactionRate(),
      cacheHitRate: this.getCacheHitRate(),
    }
  }

  reset(): void {
    this.samples = []
  }

  private getCompactionRate(): number {
    if (this.samples.length === 0) return 0
    const triggered = this.samples.filter(s => s.triggeredCompaction === true).length
    return triggered / this.samples.length
  }

  private getCacheHitRate(): number {
    if (this.samples.length === 0) return 0
    const hits = this.samples.filter(s => s.cacheHit === true).length
    return hits / this.samples.length
  }
}

function computePercentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  const n = sorted.length
  if (n === 0) return 0
  const index = Math.min(Math.max(Math.ceil(p * n) - 1, 0), n - 1)
  return sorted[index]!
}
