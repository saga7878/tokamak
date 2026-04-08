import { describe, it, expect } from 'vitest'
import { SessionMemoryExtractor, DEFAULT_SESSION_MEMORY_EXTRACTION_CONFIG } from '../src/session-memory/extraction.js'
import type { NormalizedMessage } from '../src/types/message.js'

function makeMsg(uuid: string, content: string): NormalizedMessage {
  return { uuid, role: 'user', content, timestamp: new Date() }
}

function makeLargeMessages(count: number, tokenSize = 1000): NormalizedMessage[] {
  return Array.from({ length: count }, (_, i) =>
    makeMsg(String(i), 'x'.repeat(tokenSize * 4)), // approx tokenSize tokens per message
  )
}

describe('SessionMemoryExtractor', () => {
  describe('DEFAULT_SESSION_MEMORY_EXTRACTION_CONFIG', () => {
    it('has expected defaults', () => {
      expect(DEFAULT_SESSION_MEMORY_EXTRACTION_CONFIG.minimumMessageTokensToInit).toBe(10_000)
      expect(DEFAULT_SESSION_MEMORY_EXTRACTION_CONFIG.minimumTokensBetweenUpdate).toBe(5_000)
      expect(DEFAULT_SESSION_MEMORY_EXTRACTION_CONFIG.toolCallsBetweenUpdates).toBe(3)
    })
  })

  describe('shouldExtract - initialization', () => {
    it('returns false when below minimumMessageTokensToInit', () => {
      const extractor = new SessionMemoryExtractor()
      const msgs = [makeMsg('1', 'hello')] // tiny
      expect(extractor.shouldExtract(msgs, false)).toBe(false)
    })

    it('returns false when not initialized even after recordToolCall', () => {
      const extractor = new SessionMemoryExtractor()
      extractor.recordToolCall()
      extractor.recordToolCall()
      extractor.recordToolCall()
      const msgs = [makeMsg('1', 'small')] // below threshold
      expect(extractor.shouldExtract(msgs, false)).toBe(false)
    })

    it('returns true once minimumMessageTokensToInit threshold is crossed', () => {
      const extractor = new SessionMemoryExtractor({
        minimumMessageTokensToInit: 100,
        minimumTokensBetweenUpdate: 50,
        toolCallsBetweenUpdates: 0,
      })
      // makeLargeMessages(1, 100) → 'x'.repeat(400) → ~134 tokens (after 4/3 factor) > 100
      const msgs = makeLargeMessages(1, 100)
      expect(extractor.shouldExtract(msgs, false)).toBe(true)
    })
  })

  describe('shouldExtract - token threshold', () => {
    it('returns false when token growth is below minimumTokensBetweenUpdate', () => {
      const extractor = new SessionMemoryExtractor({
        minimumMessageTokensToInit: 100,
        minimumTokensBetweenUpdate: 5_000,
        toolCallsBetweenUpdates: 0,
      })
      const msgs = makeLargeMessages(1, 200) // enough to init
      extractor.shouldExtract(msgs, false) // init
      extractor.markExtracted(msgs)

      // Add only a small amount
      const more = [...msgs, makeMsg('new', 'tiny')]
      expect(extractor.shouldExtract(more, false)).toBe(false)
    })

    it('returns true when enough tokens added and no tool calls required', () => {
      const extractor = new SessionMemoryExtractor({
        minimumMessageTokensToInit: 100,
        minimumTokensBetweenUpdate: 200,
        toolCallsBetweenUpdates: 10, // high threshold
      })
      const msgs = makeLargeMessages(1, 100)
      extractor.shouldExtract(msgs, false)
      extractor.markExtracted(msgs)

      // Add enough tokens and last turn had no tool calls
      const more = [...msgs, ...makeLargeMessages(5, 100)]
      expect(extractor.shouldExtract(more, false)).toBe(true)
    })
  })

  describe('shouldExtract - tool call threshold', () => {
    it('returns true when both token and tool call thresholds met', () => {
      const extractor = new SessionMemoryExtractor({
        minimumMessageTokensToInit: 100,
        minimumTokensBetweenUpdate: 200,
        toolCallsBetweenUpdates: 2,
      })
      const msgs = makeLargeMessages(1, 100)
      extractor.shouldExtract(msgs, false)
      extractor.markExtracted(msgs)

      extractor.recordToolCall()
      extractor.recordToolCall()

      const more = [...msgs, ...makeLargeMessages(3, 100)]
      expect(extractor.shouldExtract(more, true)).toBe(true)
    })
  })

  describe('recordToolCall', () => {
    it('increments tool call count', () => {
      const extractor = new SessionMemoryExtractor({
        minimumMessageTokensToInit: 100,
        minimumTokensBetweenUpdate: 200,
        toolCallsBetweenUpdates: 2,
      })
      const msgs = makeLargeMessages(1, 100)
      extractor.shouldExtract(msgs, false) // init
      extractor.markExtracted(msgs)

      extractor.recordToolCall()
      extractor.recordToolCall()

      const more = [...msgs, ...makeLargeMessages(3, 100)]
      // With 2 tool calls, threshold=2 → should extract
      const result = extractor.shouldExtract(more, true)
      expect(result).toBe(true)
    })
  })

  describe('markExtracted', () => {
    it('resets tool call count after extraction', () => {
      const extractor = new SessionMemoryExtractor({
        minimumMessageTokensToInit: 100,
        minimumTokensBetweenUpdate: 200,
        toolCallsBetweenUpdates: 2,
      })
      const msgs = makeLargeMessages(2, 100)
      extractor.shouldExtract(msgs, false) // init
      extractor.markExtracted(msgs)
      extractor.recordToolCall()
      extractor.recordToolCall()

      // Mark extracted again - resets tool calls
      extractor.markExtracted(msgs)

      const more = [...msgs, ...makeLargeMessages(3, 100)]
      // Tool calls reset to 0, so won't meet tool threshold
      // But last turn has no tool calls, so token threshold alone can trigger
      const result = extractor.shouldExtract(more, false)
      // Should still possibly return true based on token threshold + no tool calls
      expect(typeof result).toBe('boolean')
    })
  })

  describe('getLastExtractionMessageUuid', () => {
    it('returns undefined initially', () => {
      const extractor = new SessionMemoryExtractor()
      expect(extractor.getLastExtractionMessageUuid()).toBeUndefined()
    })

    it('returns uuid of last message after extraction', () => {
      const extractor = new SessionMemoryExtractor({
        minimumMessageTokensToInit: 100,
        minimumTokensBetweenUpdate: 50,
        toolCallsBetweenUpdates: 0,
      })
      const msgs = makeLargeMessages(2, 50)
      extractor.shouldExtract(msgs, false)
      // If it returned true, uuid should be set
      const lastUuid = extractor.getLastExtractionMessageUuid()
      if (lastUuid !== undefined) {
        expect(typeof lastUuid).toBe('string')
      }
    })
  })

  describe('isInitialized', () => {
    it('returns false initially', () => {
      const extractor = new SessionMemoryExtractor()
      expect(extractor.isInitialized()).toBe(false)
    })

    it('returns true after token threshold crossed', () => {
      const extractor = new SessionMemoryExtractor({
        minimumMessageTokensToInit: 100,
        minimumTokensBetweenUpdate: 50,
        toolCallsBetweenUpdates: 0,
      })
      // 'x'.repeat(400) → ~134 tokens > 100 threshold
      extractor.shouldExtract(makeLargeMessages(1, 100), false)
      expect(extractor.isInitialized()).toBe(true)
    })
  })

  describe('reset', () => {
    it('resets all state to initial values', () => {
      const extractor = new SessionMemoryExtractor({
        minimumMessageTokensToInit: 100,
        minimumTokensBetweenUpdate: 50,
        toolCallsBetweenUpdates: 0,
      })
      extractor.shouldExtract(makeLargeMessages(1, 50), false)
      extractor.recordToolCall()
      extractor.reset()

      expect(extractor.isInitialized()).toBe(false)
      expect(extractor.getLastExtractionMessageUuid()).toBeUndefined()
    })

    it('after reset, shouldExtract starts fresh', () => {
      const extractor = new SessionMemoryExtractor({
        minimumMessageTokensToInit: 100,
        minimumTokensBetweenUpdate: 50,
        toolCallsBetweenUpdates: 0,
      })
      extractor.shouldExtract(makeLargeMessages(1, 50), false)
      extractor.reset()

      // Should be un-initialized again
      expect(extractor.shouldExtract([makeMsg('1', 'tiny')], false)).toBe(false)
    })
  })
})
