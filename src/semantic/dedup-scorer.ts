import type { NormalizedMessage } from '../types/message.js'
import { extractText } from '../utils/message-helpers.js'
import { computeSimilarityMatrix } from './similarity.js'

/** 语义去重评分结果 */
export type MessageImportanceScore = {
  uuid: string
  /** 重要性评分 0-1（越高越应保留） */
  score: number
  /** true = 与其他消息语义高度相似，可优先压缩 */
  isRedundant: boolean
  /** 与最相似消息的相似度 */
  maxSimilarity: number
}

export type SemanticDedupConfig = {
  /** 相似度超过此阈值认为语义重复（默认 0.85） */
  similarityThreshold: number
  /** 时间权重衰减系数（默认 0.01，越新的消息权重越高） */
  timeDecayFactor: number
}

const DEFAULT_CONFIG: SemanticDedupConfig = {
  similarityThreshold: 0.85,
  timeDecayFactor: 0.01,
}

/**
 * 语义去重评分器（超越 Claude Code 的新增优化）。
 *
 * 在压缩前用向量相似度识别冗余消息，使压缩策略优先丢弃语义重复的内容，
 * 保留语义独特且近期的消息。
 *
 * 评分公式：
 *   uniquenessScore = 1 - max_similarity_with_others（越独特越高）
 *   timeWeight = exp(-timeDecayFactor * indexFromEnd)（越新越高）
 *   finalScore = uniquenessScore * 0.7 + timeWeight * 0.3
 */
export class SemanticDedupScorer {
  private config: SemanticDedupConfig

  constructor(config: Partial<SemanticDedupConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config }
  }

  /**
   * 对消息列表进行语义去重评分。
   * @param messages  要评分的消息列表
   * @param embedder  文本嵌入函数（由适配器或外部提供）
   */
  async scoreMessages(
    messages: NormalizedMessage[],
    embedder: (text: string) => Promise<number[] | null>,
  ): Promise<MessageImportanceScore[]> {
    if (messages.length === 0) return []

    // 1. 提取每条消息的文本
    const texts = messages.map(m => extractText(m))

    // 2. 批量获取嵌入向量（跳过空文本）
    const embeddings = await Promise.all(texts.map(t => embedder(t)))

    // 3. 过滤掉嵌入失败的消息（当做独特内容处理）
    const validEmbeddings: number[][] = embeddings.map(e => e ?? [])
    const hasEmbeddings = validEmbeddings.some(e => e.length > 0)

    if (!hasEmbeddings) {
      // 无嵌入数据，所有消息按时间权重排序
      return messages.map((msg, i) => ({
        uuid: msg.uuid,
        score: Math.exp(-this.config.timeDecayFactor * (messages.length - 1 - i)),
        isRedundant: false,
        maxSimilarity: 0,
      }))
    }

    // 4. 计算相似度矩阵
    const similarityMatrix = computeSimilarityMatrix(validEmbeddings)

    // 5. 为每条消息打分
    return messages.map((msg, i) => {
      const similarities = similarityMatrix[i] ?? []
      // 与其他消息的最大相似度（排除自身）
      const maxSimilarity = Math.max(
        0,
        ...similarities.filter((_, j) => j !== i),
      )

      // 时间权重：越新的消息（index 越大）权重越高
      const timeWeight = Math.exp(
        -this.config.timeDecayFactor * (messages.length - 1 - i),
      )

      const uniquenessScore = 1 - maxSimilarity
      const finalScore = uniquenessScore * 0.7 + timeWeight * 0.3

      return {
        uuid: msg.uuid,
        score: finalScore,
        isRedundant: maxSimilarity > this.config.similarityThreshold,
        maxSimilarity,
      }
    })
  }

  /**
   * 根据语义评分对消息排序，返回"可优先压缩"的消息 uuid 列表。
   * score 越低的消息越可以被压缩掉。
   */
  async getRankedForCompaction(
    messages: NormalizedMessage[],
    embedder: (text: string) => Promise<number[] | null>,
  ): Promise<string[]> {
    const scores = await this.scoreMessages(messages, embedder)
    return scores
      .sort((a, b) => a.score - b.score) // 低分（冗余）在前
      .map(s => s.uuid)
  }
}
