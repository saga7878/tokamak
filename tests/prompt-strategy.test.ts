import { describe, it, expect } from 'vitest'
import type {
  CompactPromptStrategy,
  CompactPromptOptions,
  IncrementalCompactPromptOptions,
} from '../src/types/compaction.js'

describe('CompactPromptStrategy interface shape', () => {
  it('allows a minimal concrete implementation to satisfy the interface', () => {
    const stub: CompactPromptStrategy = {
      name: 'stub',
      buildFull: (_opts: CompactPromptOptions) => 'FULL',
      buildPartial: (_opts: CompactPromptOptions) => 'PARTIAL',
      buildIncremental: (_opts: IncrementalCompactPromptOptions) => `INC:${_opts.previousSummary}`,
    }
    expect(stub.buildFull({})).toBe('FULL')
    expect(stub.buildPartial({})).toBe('PARTIAL')
    expect(stub.buildIncremental({ previousSummary: 'prev' })).toBe('INC:prev')
  })
})
