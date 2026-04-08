import { describe, it, expect } from 'vitest'
import { CompactionSessionRegistry } from '../src/middleware/compaction-session.js'

describe('CompactionSessionRegistry', () => {
  it('returns default state for new session', () => {
    const registry = new CompactionSessionRegistry()
    const state = registry.get('s1')
    expect(state.consecutiveFailures).toBe(0)
    expect(state.turnsSinceCompact).toBe(0)
    expect(state.lastCompactTurnId).toBeUndefined()
  })

  it('recordFailure increments and returns new count', () => {
    const registry = new CompactionSessionRegistry()
    expect(registry.recordFailure('s1')).toBe(1)
    expect(registry.recordFailure('s1')).toBe(2)
    expect(registry.get('s1').consecutiveFailures).toBe(2)
  })

  it('resetFailures sets count to 0', () => {
    const registry = new CompactionSessionRegistry()
    registry.recordFailure('s1')
    registry.recordFailure('s1')
    registry.resetFailures('s1')
    expect(registry.get('s1').consecutiveFailures).toBe(0)
  })

  it('getConsecutiveFailures returns 0 for unknown session', () => {
    const registry = new CompactionSessionRegistry()
    expect(registry.getConsecutiveFailures('unknown')).toBe(0)
  })

  it('incrementTurns increments turns count', () => {
    const registry = new CompactionSessionRegistry()
    registry.incrementTurns('s1')
    registry.incrementTurns('s1')
    expect(registry.get('s1').turnsSinceCompact).toBe(2)
  })

  it('recordCompaction resets turns and sets turnId', () => {
    const registry = new CompactionSessionRegistry()
    registry.incrementTurns('s1')
    registry.incrementTurns('s1')
    registry.recordCompaction('s1', 'turn-123')
    const state = registry.get('s1')
    expect(state.turnsSinceCompact).toBe(0)
    expect(state.lastCompactTurnId).toBe('turn-123')
  })

  it('getTurnsSinceCompact returns 0 for new session', () => {
    const registry = new CompactionSessionRegistry()
    expect(registry.getTurnsSinceCompact('s1')).toBe(0)
  })

  it('getLastCompactTurnId returns undefined for new session', () => {
    const registry = new CompactionSessionRegistry()
    expect(registry.getLastCompactTurnId('s1')).toBeUndefined()
  })

  it('clearSession removes all session state', () => {
    const registry = new CompactionSessionRegistry()
    registry.recordFailure('s1')
    registry.incrementTurns('s1')
    registry.recordCompaction('s1', 'turn-1')
    registry.clearSession('s1')
    const state = registry.get('s1')
    expect(state.consecutiveFailures).toBe(0)
    expect(state.turnsSinceCompact).toBe(0)
    expect(state.lastCompactTurnId).toBeUndefined()
  })

  it('independent sessions do not interfere', () => {
    const registry = new CompactionSessionRegistry()
    registry.recordFailure('s1')
    registry.recordFailure('s1')
    registry.incrementTurns('s2')
    expect(registry.get('s1').consecutiveFailures).toBe(2)
    expect(registry.get('s1').turnsSinceCompact).toBe(0)
    expect(registry.get('s2').consecutiveFailures).toBe(0)
    expect(registry.get('s2').turnsSinceCompact).toBe(1)
  })
})
