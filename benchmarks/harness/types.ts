import type { NormalizedMessage } from '../../src/types/message.js'

/** 单条基准样本：输入上下文 + 期望答案 */
export interface BenchmarkSample {
  id: string
  messages: NormalizedMessage[]
  /** Ground truth；语义由具体任务决定（NIAH 下是 needle 字符串） */
  expected: string
  meta?: Record<string, unknown>
}

/**
 * prepare() 的可选上下文——检索型策略（Mem0）需要 query，session 级策略
 * （Tokamak 的 session-memory）需要稳定的 sessionKey 来隔离状态。
 * 纯压缩型策略（noop/truncate/summary-memory）可以完全忽略这个参数。
 */
export interface PrepareContext {
  query?: string
  sessionKey?: string
}

/** 策略：把原始上下文变成要真正发给 LLM 的上下文 */
export interface ContextStrategy {
  readonly name: string
  prepare(
    messages: NormalizedMessage[],
    context?: PrepareContext,
  ): Promise<{
    messages: NormalizedMessage[]
    tokensBefore: number
    tokensAfter: number
  }>
}

/** 打分器：给定（压缩后的上下文 + query）→ 答案 → 分数 */
export interface TaskJudge {
  answer(messages: NormalizedMessage[], query: string): Promise<string>
  /**
   * 1 = 正确，0 = 错误，允许 (0,1) 的软分。
   * 可以是同步（exact match）或异步（LLM-as-judge）。
   */
  score(answer: string, expected: string): number | Promise<number>
}

export interface SampleResult {
  sampleId: string
  tokensBefore: number
  tokensAfter: number
  compressionRatio: number
  score: number
  latencyMs: number
  error?: string
}

export interface BenchmarkReport {
  strategy: string
  task: string
  samples: SampleResult[]
  aggregate: {
    avgCompressionRatio: number
    avgScore: number
    /** 相对于选定 baseline 的分数保留率；初始为 1，computeScoreRetention() 填入 */
    scoreRetention: number
    avgLatencyMs: number
    totalTokensBefore: number
    totalTokensAfter: number
  }
}
