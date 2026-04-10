import type { MultiTurnSample } from '../tasks/multi-turn.js'
import type {
  BenchmarkReport,
  ContextStrategy,
  SampleResult,
  TaskJudge,
} from './types.js'

export interface RunMultiTurnBenchmarkParams {
  strategy: ContextStrategy
  task: string
  samples: MultiTurnSample[]
  judge: TaskJudge
  query: (sample: MultiTurnSample) => string
}

/**
 * Multi-turn 跑分器——与单轮不同，这里要**按轮累积 token**。
 *
 * 每个样本的执行流程：
 *   1. ctx = sample.turns[0]
 *   2. prepared = strategy.prepare(ctx)
 *   3. 记录 tokens_after_turn_0（这就是"本轮调 LLM 会花的 token"）
 *   4. ctx = prepared.messages + sample.turns[1]   ← 关键：下一轮基于已压缩的状态
 *   5. prepared = strategy.prepare(ctx)
 *   6. 记录 tokens_after_turn_1
 *   ...循环到 turn N
 *   最终 prepared 送给 judge 打分
 *
 * `tokensAfter` 字段记录的是**整个会话所有轮次的 token 总和**，
 * 这才是真实 API 账单会计算的东西。
 *
 * 这个跑分法暴露 Tokamak 的核心架构优势：**session 级 incremental compact**
 * —— Tokamak 在第 t 轮复用第 t-1 轮的 summary；而 LangChain 的
 * SummaryBufferMemory 每次都从头摘要，每轮都在为相同的历史付费。
 */
export async function runMultiTurnBenchmark(
  params: RunMultiTurnBenchmarkParams,
): Promise<BenchmarkReport> {
  const { strategy, task, samples, judge, query } = params
  const results: SampleResult[] = []

  for (const sample of samples) {
    const started = Date.now()
    try {
      let ctx = [...sample.turns[0]!]
      let cumulativeTokensBefore = 0
      let cumulativeTokensAfter = 0

      for (let t = 0; t < sample.turns.length; t++) {
        if (t > 0) ctx = [...ctx, ...sample.turns[t]!]
        const { messages: prepared, tokensBefore, tokensAfter } =
          await strategy.prepare(ctx)
        cumulativeTokensBefore += tokensBefore
        cumulativeTokensAfter += tokensAfter
        ctx = prepared
      }

      // Final evaluation: 最后一轮处理完的 ctx 送给 judge
      const answer = await judge.answer(ctx, query(sample))
      const score = await judge.score(answer, sample.expected)

      results.push({
        sampleId: sample.id,
        tokensBefore: cumulativeTokensBefore,
        tokensAfter: cumulativeTokensAfter,
        compressionRatio:
          cumulativeTokensBefore === 0 ? 1 : cumulativeTokensAfter / cumulativeTokensBefore,
        score,
        latencyMs: Date.now() - started,
      })
    } catch (err) {
      results.push({
        sampleId: sample.id,
        tokensBefore: 0,
        tokensAfter: 0,
        compressionRatio: 1,
        score: 0,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const n = Math.max(1, results.length)
  const totalTokensBefore = results.reduce((s, r) => s + r.tokensBefore, 0)
  const totalTokensAfter = results.reduce((s, r) => s + r.tokensAfter, 0)

  return {
    strategy: strategy.name,
    task,
    samples: results,
    aggregate: {
      avgCompressionRatio: results.reduce((s, r) => s + r.compressionRatio, 0) / n,
      avgScore: results.reduce((s, r) => s + r.score, 0) / n,
      scoreRetention: 1,
      avgLatencyMs: results.reduce((s, r) => s + r.latencyMs, 0) / n,
      totalTokensBefore,
      totalTokensAfter,
    },
  }
}
