import { describe, it, expect } from 'vitest'
import { noopEmitter } from '../src/telemetry/events.js'

describe('noopEmitter', () => {
  it('is a function', () => {
    expect(typeof noopEmitter).toBe('function')
  })

  it('does not throw when called with any event', () => {
    expect(() => noopEmitter({
      type: 'full_compact',
      isAutoCompact: true,
      preCompactTokenCount: 1000,
      postCompactTokenCount: 200,
      messagesSummarized: 10,
      timestamp: new Date(),
    })).not.toThrow()
  })

  it('does not throw for micro_compact event', () => {
    expect(() => noopEmitter({
      type: 'micro_compact',
      variant: 'time_based',
      toolsCleared: 3,
      timestamp: new Date(),
    })).not.toThrow()
  })

  it('does not throw for session_memory_compact event', () => {
    expect(() => noopEmitter({
      type: 'session_memory_compact',
      preCompactTokenCount: 1000,
      postCompactTokenCount: 500,
      messagesKept: 5,
      timestamp: new Date(),
    })).not.toThrow()
  })

  it('does not throw for auto_compact_failed event', () => {
    expect(() => noopEmitter({
      type: 'auto_compact_failed',
      consecutiveFailures: 1,
      circuitBreakerOpen: false,
      timestamp: new Date(),
    })).not.toThrow()
  })

  it('returns undefined', () => {
    const result = noopEmitter({
      type: 'micro_compact',
      variant: 'cache_edit',
      toolsCleared: 0,
      timestamp: new Date(),
    })
    expect(result).toBeUndefined()
  })
})
