import { describe, it, expect } from 'vitest'
import { SemanticDedupScorer } from '../src/semantic/dedup-scorer.js'
import type { NormalizedMessage } from '../src/types/message.js'

function makeMsg(uuid: string, text: string): NormalizedMessage {
  return { uuid, role: 'user', content: text, timestamp: new Date() }
}

const nullEmbedder = async (_text: string): Promise<number[] | null> => null
const fixedEmbedder = async (text: string): Promise<number[] | null> => {
  // Return a simple embedding based on text length
  return [text.length, 1, 0]
}

describe('SemanticDedupScorer', () => {
  it('returns empty array for empty messages', async () => {
    const scorer = new SemanticDedupScorer()
    const result = await scorer.scoreMessages([], fixedEmbedder)
    expect(result).toEqual([])
  })

  it('handles case where all embeddings fail (null embedder)', async () => {
    const scorer = new SemanticDedupScorer()
    const messages = [makeMsg('1', 'hello'), makeMsg('2', 'world')]
    const scores = await scorer.scoreMessages(messages, nullEmbedder)
    expect(scores).toHaveLength(2)
    // All scored by time weight only
    for (const s of scores) {
      expect(s.isRedundant).toBe(false)
      expect(s.maxSimilarity).toBe(0)
      expect(s.score).toBeGreaterThan(0)
    }
  })

  it('assigns uuid correctly', async () => {
    const scorer = new SemanticDedupScorer()
    const messages = [makeMsg('msg-1', 'text one'), makeMsg('msg-2', 'text two')]
    const scores = await scorer.scoreMessages(messages, nullEmbedder)
    expect(scores[0]!.uuid).toBe('msg-1')
    expect(scores[1]!.uuid).toBe('msg-2')
  })

  it('scores each message with valid values when embedder works', async () => {
    const scorer = new SemanticDedupScorer()
    const messages = [makeMsg('1', 'hello'), makeMsg('2', 'world')]
    const scores = await scorer.scoreMessages(messages, fixedEmbedder)
    expect(scores).toHaveLength(2)
    for (const s of scores) {
      expect(s.score).toBeGreaterThanOrEqual(0)
      expect(s.score).toBeLessThanOrEqual(1)
      expect(typeof s.isRedundant).toBe('boolean')
      expect(s.maxSimilarity).toBeGreaterThanOrEqual(0)
    }
  })

  it('marks identical content as redundant with low threshold', async () => {
    const identicalEmbedder = async (_text: string): Promise<number[] | null> => [1, 0, 0]
    const scorer = new SemanticDedupScorer({ similarityThreshold: 0.5 })
    const messages = [
      makeMsg('1', 'same content'),
      makeMsg('2', 'same content'),
      makeMsg('3', 'same content'),
    ]
    const scores = await scorer.scoreMessages(messages, identicalEmbedder)
    // All messages identical → all should be redundant (similarity=1 > 0.5 threshold)
    // Except possibly the first which has no other vectors to compare to in a unique way
    const redundantCount = scores.filter(s => s.isRedundant).length
    expect(redundantCount).toBeGreaterThan(0)
  })

  it('recent messages have higher time weight', async () => {
    const scorer = new SemanticDedupScorer()
    const messages = [
      makeMsg('old', 'old message'),
      makeMsg('new', 'new message'),
    ]
    const scores = await scorer.scoreMessages(messages, nullEmbedder)
    // Later messages (index closer to end) get higher time weight
    const oldScore = scores.find(s => s.uuid === 'old')!
    const newScore = scores.find(s => s.uuid === 'new')!
    expect(newScore.score).toBeGreaterThan(oldScore.score)
  })

  it('uses custom config', async () => {
    const scorer = new SemanticDedupScorer({
      similarityThreshold: 0.99,
      timeDecayFactor: 0.001,
    })
    const messages = [makeMsg('1', 'hello'), makeMsg('2', 'world')]
    const scores = await scorer.scoreMessages(messages, nullEmbedder)
    expect(scores).toHaveLength(2)
  })

  it('getRankedForCompaction returns uuids sorted by score ascending', async () => {
    const scorer = new SemanticDedupScorer()
    const messages = [
      makeMsg('first', 'old message'), // lower score (older)
      makeMsg('second', 'new message'), // higher score (newer)
    ]
    const ranked = await scorer.getRankedForCompaction(messages, nullEmbedder)
    expect(ranked).toHaveLength(2)
    expect(ranked[0]).toBe('first') // lower score = first to compact
    expect(ranked[1]).toBe('second')
  })

  it('getRankedForCompaction returns empty for empty messages', async () => {
    const scorer = new SemanticDedupScorer()
    const result = await scorer.getRankedForCompaction([], fixedEmbedder)
    expect(result).toEqual([])
  })

  it('handles single message', async () => {
    const scorer = new SemanticDedupScorer()
    const scores = await scorer.scoreMessages([makeMsg('1', 'solo')], fixedEmbedder)
    expect(scores).toHaveLength(1)
    expect(scores[0]!.maxSimilarity).toBe(0) // no others to compare with
  })

  it('handles mix of null and valid embeddings', async () => {
    let callCount = 0
    const mixedEmbedder = async (_text: string): Promise<number[] | null> => {
      callCount++
      return callCount === 1 ? null : [1, 0, 0]
    }
    const scorer = new SemanticDedupScorer()
    const messages = [makeMsg('1', 'a'), makeMsg('2', 'b'), makeMsg('3', 'c')]
    // Should not throw
    const scores = await scorer.scoreMessages(messages, mixedEmbedder)
    expect(scores).toHaveLength(3)
  })
})
