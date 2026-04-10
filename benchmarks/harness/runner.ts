import type {
  BenchmarkReport,
  BenchmarkSample,
  ContextStrategy,
  SampleResult,
  TaskJudge,
} from './types.js'

export interface RunBenchmarkParams {
  strategy: ContextStrategy
  task: string
  samples: BenchmarkSample[]
  judge: TaskJudge
  query: (sample: BenchmarkSample) => string
  /** 并发样本数，默认 1（串行）；mem0 等有全局状态的策略应保持 1 */
  concurrency?: number | undefined
}

const PER_SAMPLE_TIMEOUT_MS = 180_000

async function runOneSample(
  strategy: ContextStrategy,
  judge: TaskJudge,
  sample: BenchmarkSample,
  query: string,
): Promise<SampleResult> {
  const started = Date.now()
  try {
    const work = (async () => {
      const { messages, tokensBefore, tokensAfter } = await strategy.prepare(sample.messages, {
        query,
        sessionKey: sample.id,
      })
      const answer = await judge.answer(messages, query)
      const score = await judge.score(answer, sample.expected)
      return { messages, tokensBefore, tokensAfter, score }
    })()
    const timer: { id?: NodeJS.Timeout } = {}
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer.id = setTimeout(
        () => reject(new Error(`sample ${sample.id} timed out after ${PER_SAMPLE_TIMEOUT_MS}ms`)),
        PER_SAMPLE_TIMEOUT_MS,
      )
    })
    let done: Awaited<typeof work>
    try {
      done = await Promise.race([work, timeoutPromise])
    } finally {
      if (timer.id) clearTimeout(timer.id)
    }
    return {
      sampleId: sample.id,
      tokensBefore: done.tokensBefore,
      tokensAfter: done.tokensAfter,
      compressionRatio: done.tokensBefore === 0 ? 1 : done.tokensAfter / done.tokensBefore,
      score: done.score,
      latencyMs: Date.now() - started,
    }
  } catch (err) {
    return {
      sampleId: sample.id,
      tokensBefore: 0,
      tokensAfter: 0,
      compressionRatio: 1,
      score: 0,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

export async function runBenchmark(params: RunBenchmarkParams): Promise<BenchmarkReport> {
  const { strategy, task, samples, judge, query } = params
  const concurrency = params.concurrency ?? 1
  const results: SampleResult[] = new Array(samples.length)

  if (concurrency <= 1) {
    // 串行（Mem0 等有全局状态的策略）
    for (let i = 0; i < samples.length; i++) {
      results[i] = await runOneSample(strategy, judge, samples[i]!, query(samples[i]!))
    }
  } else {
    // 并发池——最多 concurrency 个 sample 同时跑
    let nextIdx = 0
    async function worker(): Promise<void> {
      while (nextIdx < samples.length) {
        const idx = nextIdx++
        const sample = samples[idx]!
        results[idx] = await runOneSample(strategy, judge, sample, query(sample))
      }
    }
    const workers = Array.from({ length: Math.min(concurrency, samples.length) }, () => worker())
    await Promise.all(workers)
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

/** 以 baseline 的 avgScore 为基准，计算另一份报告的分数保留率 */
export function computeScoreRetention(
  report: BenchmarkReport,
  baseline: BenchmarkReport,
): BenchmarkReport {
  const base = baseline.aggregate.avgScore || 1
  return {
    ...report,
    aggregate: {
      ...report.aggregate,
      scoreRetention: report.aggregate.avgScore / base,
    },
  }
}
