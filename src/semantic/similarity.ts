/**
 * 向量相似度计算工具。
 * 用于语义去重：计算消息嵌入向量之间的余弦相似度。
 */

/** 余弦相似度，范围 [-1, 1]（语义相关性越高越接近 1） */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0

  let dot = 0
  let normA = 0
  let normB = 0

  for (let i = 0; i < a.length; i++) {
    const ai = a[i] ?? 0
    const bi = b[i] ?? 0
    dot += ai * bi
    normA += ai * ai
    normB += bi * bi
  }

  const denominator = Math.sqrt(normA) * Math.sqrt(normB)
  if (denominator === 0) return 0
  return dot / denominator
}

/**
 * 计算消息嵌入向量矩阵（N×N）的余弦相似度。
 * @returns similarity[i][j] = cosineSimilarity(embeddings[i], embeddings[j])
 */
export function computeSimilarityMatrix(embeddings: number[][]): number[][] {
  const n = embeddings.length
  const matrix: number[][] = Array.from({ length: n }, () => new Array(n).fill(0) as number[])

  for (let i = 0; i < n; i++) {
    for (let j = i; j < n; j++) {
      if (i === j) {
        matrix[i]![j] = 1
      } else {
        const sim = cosineSimilarity(embeddings[i]!, embeddings[j]!)
        matrix[i]![j] = sim
        matrix[j]![i] = sim
      }
    }
  }

  return matrix
}
