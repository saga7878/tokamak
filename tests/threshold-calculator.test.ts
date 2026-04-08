import { describe, it, expect, vi, afterEach } from 'vitest'
import { ThresholdCalculator } from '../src/middleware/threshold-calculator.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { TokenCountResult } from '../src/types/adapter.js'
import type { CacheScope } from '../src/types/cache.js'

class MockAdapter extends BaseLLMAdapter {
  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(msgs: NormalizedMessage[]): unknown[] { return msgs }
  getModelConfig(_model: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 32_000, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(): Promise<string> { return '<summary>ok</summary>' }
  injectCacheBreakpoints(msgs: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return msgs }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('ThresholdCalculator', () => {
  it('computes thresholds from model config', () => {
    const calc = new ThresholdCalculator({
      adapter: new MockAdapter(),
      model: 'mock',
    })
    const t = calc.getThresholds()
    // effectiveWindow = 200_000 - min(32_000, 20_000) = 180_000
    expect(t.effectiveWindow).toBe(180_000)
    // autoCompactThreshold = 180_000 - 13_000 = 167_000
    expect(t.autoCompactThreshold).toBe(167_000)
    // warningThreshold = 180_000 - 20_000 = 160_000
    expect(t.warningThreshold).toBe(160_000)
    // blockingLimit = 180_000 - 3_000 = 177_000
    expect(t.blockingLimit).toBe(177_000)
  })

  it('uses custom bufferTokens', () => {
    const calc = new ThresholdCalculator({
      adapter: new MockAdapter(),
      model: 'mock',
      bufferTokens: 5_000,
    })
    const t = calc.getThresholds()
    // autoCompactThreshold = 180_000 - 5_000 = 175_000
    expect(t.autoCompactThreshold).toBe(175_000)
  })

  it('respects CLAUDE_CODE_AUTO_COMPACT_WINDOW env', () => {
    vi.stubEnv('CLAUDE_CODE_AUTO_COMPACT_WINDOW', '100000')
    const calc = new ThresholdCalculator({
      adapter: new MockAdapter(),
      model: 'mock',
    })
    const t = calc.getThresholds()
    // effectiveWindow = min(200_000, 100_000) - 20_000 = 80_000
    expect(t.effectiveWindow).toBe(80_000)
  })

  it('respects CLAUDE_AUTOCOMPACT_PCT_OVERRIDE env', () => {
    vi.stubEnv('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE', '50')
    const calc = new ThresholdCalculator({
      adapter: new MockAdapter(),
      model: 'mock',
    })
    const t = calc.getThresholds()
    // percentageThreshold = floor(180_000 * 0.5) = 90_000
    // normalThreshold = 180_000 - 13_000 = 167_000
    // autoCompactThreshold = min(90_000, 167_000) = 90_000
    expect(t.autoCompactThreshold).toBe(90_000)
  })

  it('getWarningState computes percentLeft correctly', () => {
    const calc = new ThresholdCalculator({
      adapter: new MockAdapter(),
      model: 'mock',
    })
    const state = calc.getWarningState(90_000)
    // effectiveWindow = 180_000
    // percentLeft = (180_000 - 90_000) / 180_000 * 100 = 50
    expect(state.percentLeft).toBe(50)
    expect(state.isAboveWarningThreshold).toBe(false) // 90_000 < 160_000
    expect(state.isAboveAutoCompactThreshold).toBe(false) // 90_000 < 167_000
    expect(state.isAboveBlockingLimit).toBe(false) // 90_000 < 177_000
  })

  it('getWarningState detects above thresholds', () => {
    const calc = new ThresholdCalculator({
      adapter: new MockAdapter(),
      model: 'mock',
    })
    const state = calc.getWarningState(178_000)
    expect(state.isAboveWarningThreshold).toBe(true)
    expect(state.isAboveErrorThreshold).toBe(true)
    expect(state.isAboveAutoCompactThreshold).toBe(true)
    expect(state.isAboveBlockingLimit).toBe(true)
    expect(state.percentLeft).toBeCloseTo(1.11, 1)
  })

  it('getWarningState clamps percentLeft to 0', () => {
    const calc = new ThresholdCalculator({
      adapter: new MockAdapter(),
      model: 'mock',
    })
    const state = calc.getWarningState(200_000) // over effectiveWindow
    expect(state.percentLeft).toBe(0)
  })
})
