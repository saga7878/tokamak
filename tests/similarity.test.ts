import { describe, it, expect } from 'vitest'
import { cosineSimilarity, computeSimilarityMatrix } from '../src/semantic/similarity.js'

describe('cosineSimilarity', () => {
  it('returns 1 for identical vectors', () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1)
  })

  it('returns 0 for empty arrays', () => {
    expect(cosineSimilarity([], [])).toBe(0)
  })

  it('returns 0 when lengths differ', () => {
    expect(cosineSimilarity([1, 2], [1, 2, 3])).toBe(0)
  })

  it('returns 0 for orthogonal vectors', () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0)
  })

  it('returns -1 for opposite vectors', () => {
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1)
  })

  it('returns 0 when denominator is zero (all-zero vectors)', () => {
    expect(cosineSimilarity([0, 0, 0], [0, 0, 0])).toBe(0)
  })

  it('handles partial zero vectors correctly', () => {
    // [1,0] vs [1,0] should be 1
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1)
  })

  it('computes partial similarity correctly', () => {
    // [1,1] vs [1,0] = cos(45°) ≈ 0.707
    const sim = cosineSimilarity([1, 1], [1, 0])
    expect(sim).toBeCloseTo(Math.sqrt(2) / 2, 5)
  })
})

describe('computeSimilarityMatrix', () => {
  it('returns empty matrix for empty embeddings', () => {
    expect(computeSimilarityMatrix([])).toEqual([])
  })

  it('returns 1x1 matrix with 1.0 for single embedding', () => {
    const matrix = computeSimilarityMatrix([[1, 2, 3]])
    expect(matrix).toHaveLength(1)
    expect(matrix[0]![0]).toBe(1)
  })

  it('diagonal is always 1', () => {
    const embeddings = [[1, 0], [0, 1], [1, 1]]
    const matrix = computeSimilarityMatrix(embeddings)
    expect(matrix[0]![0]).toBe(1)
    expect(matrix[1]![1]).toBe(1)
    expect(matrix[2]![2]).toBe(1)
  })

  it('is symmetric', () => {
    const embeddings = [[1, 0], [0, 1], [1, 1]]
    const matrix = computeSimilarityMatrix(embeddings)
    expect(matrix[0]![1]).toBeCloseTo(matrix[1]![0]!)
    expect(matrix[0]![2]).toBeCloseTo(matrix[2]![0]!)
    expect(matrix[1]![2]).toBeCloseTo(matrix[2]![1]!)
  })

  it('returns 0 for orthogonal vectors in matrix', () => {
    const matrix = computeSimilarityMatrix([[1, 0], [0, 1]])
    expect(matrix[0]![1]).toBeCloseTo(0)
    expect(matrix[1]![0]).toBeCloseTo(0)
  })

  it('returns NxN matrix of correct size', () => {
    const embeddings = [[1, 0], [0, 1], [1, 1], [0, 0]]
    const matrix = computeSimilarityMatrix(embeddings)
    expect(matrix).toHaveLength(4)
    for (const row of matrix) {
      expect(row).toHaveLength(4)
    }
  })
})
