import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ContextWindowManager } from '../src/middleware/context-manager.js'
import { DEFAULT_MICROCOMPACT_CONFIG } from '../src/types/compaction.js'
import { AnthropicAdapter } from '../src/adapters/anthropic.js'
import { OpenAIAdapter } from '../src/adapters/openai.js'
import type { BaseLLMAdapter } from '../src/types/adapter.js'
import { computeScoreRetention, runBenchmark } from './harness/runner.js'
import { runMultiTurnBenchmark } from './harness/multi-turn-runner.js'
import { formatReport, estimateCost } from './harness/metrics.js'
import { BenchMockAdapter } from './harness/mock-adapter.js'
import { OverrideContextWindowAdapter } from './harness/override-adapter.js'
import { OracleJudge } from './harness/stub-judge.js'
import { NoopStrategy } from './strategies/noop.js'
import { TruncateStrategy } from './strategies/truncate.js'
import { TokamakStrategy } from './strategies/tokamak.js'
import { SummaryMemoryStrategy } from './strategies/summary-memory.js'
import { buildNeedleSamples } from './tasks/needle.js'
import { buildMultiTurnSamples } from './tasks/multi-turn.js'
import type { BenchmarkReport, ContextStrategy, TaskJudge } from './harness/types.js'

type Mode = 'mock' | 'real-claude' | 'real-deepseek' | 'real-openai'

interface Provider {
  label: string
  model: string
  pricePerMTokInput: number
  createAdapter(): Promise<BaseLLMAdapter>
  createJudge(): Promise<import('./harness/types.js').TaskJudge>
}

/**
 * 模式选择：
 *   mock          — 默认，零 API key，跑合成 smoke test，秒级完成
 *   real-claude   — ANTHROPIC_API_KEY  + TOKAMAK_BENCH_REAL=1
 *   real-deepseek — DEEPSEEK_API_KEY   + TOKAMAK_BENCH_REAL=1  (便宜 10-20 倍，推荐)
 *   real-openai   — OPENAI_API_KEY     + TOKAMAK_BENCH_REAL=1
 */
function detectMode(): Mode {
  const optedIn = process.env['TOKAMAK_BENCH_REAL'] === '1'
  if (!optedIn) return 'mock'
  if (process.env['DEEPSEEK_API_KEY']) return 'real-deepseek'
  if (process.env['ANTHROPIC_API_KEY']) return 'real-claude'
  if (process.env['OPENAI_API_KEY']) return 'real-openai'
  return 'mock'
}

async function buildProvider(mode: Mode): Promise<Provider | null> {
  if (mode === 'mock') return null

  if (mode === 'real-claude') {
    const Anthropic = (await import('@anthropic-ai/sdk')).default
    const client = new Anthropic()
    const model = 'claude-haiku-4-5'
    return {
      label: 'claude',
      model,
      pricePerMTokInput: 0.8,
      async createAdapter() {
        return new AnthropicAdapter({ client, model, enablePromptCaching: false })
      },
      async createJudge() {
        const { RealClaudeJudge } = await import('./harness/real-llm-judge.js')
        return new RealClaudeJudge(client, model)
      },
    }
  }

  if (mode === 'real-deepseek') {
    const OpenAI = (await import('openai')).default
    const client = new OpenAI({
      apiKey: process.env['DEEPSEEK_API_KEY']!,
      baseURL: 'https://api.deepseek.com/v1',
    })
    const model = 'deepseek-chat'
    return {
      label: 'deepseek',
      model,
      pricePerMTokInput: 0.27,
      async createAdapter() {
        return new OpenAIAdapter({ client, model })
      },
      async createJudge() {
        const { OpenAILikeJudge } = await import('./harness/openai-like-judge.js')
        return new OpenAILikeJudge(client, model, 'deepseek')
      },
    }
  }

  // real-openai
  const OpenAI = (await import('openai')).default
  const client = new OpenAI()
  const model = 'gpt-4o-mini'
  return {
    label: 'openai',
    model,
    pricePerMTokInput: 0.15,
    async createAdapter() {
      return new OpenAIAdapter({ client, model })
    },
    async createJudge() {
      const { OpenAILikeJudge } = await import('./harness/openai-like-judge.js')
      return new OpenAILikeJudge(client, model, 'openai')
    },
  }
}

const MOCK_DISCLAIMER = [
  '⚠️  SYNTHETIC SMOKE BENCHMARK — NOT PRODUCTION RESULTS',
  '    Dataset: synthetic lorem-ipsum needle-in-a-haystack',
  '    LLM:     mocked (no real API calls)',
  '    Judge:   deterministic regex match',
  '    Purpose: validate harness + show architectural trends across context sizes',
].join('\n')

function realDisclaimer(provider: Provider): string {
  return [
    '✅  REAL LLM BENCHMARK',
    '    Dataset: synthetic lorem-ipsum needle-in-a-haystack',
    `    LLM:     ${provider.label} / ${provider.model} (real API calls, real cost)`,
    `    Judge:   real ${provider.label} + regex extraction`,
    `    Pricing: ~$${provider.pricePerMTokInput}/Mtok input`,
  ].join('\n')
}

/**
 * 统一 scale 语义——mock 和 real 模式都用**相同**的 Tokamak 可见窗口，
 * 保证两种模式的压缩行为对齐。
 *
 * Tokamak 实际看到的 autoCompact 阈值由 ThresholdCalculator 计算：
 *   effectiveWindow   = contextWindowSize - min(maxOutputTokens, maxCompactOutputTokens)
 *   autoCompactThreshold = effectiveWindow - bufferTokens
 *
 * 在 mock 模式下 BenchMockAdapter 直接按 scale 里的字段构造；
 * 在 real 模式下用 OverrideContextWindowAdapter 装饰真实 adapter，
 * 让上面那个阈值公式看到的是**同样的**小窗口。
 */
interface ScaleConfig {
  label: string
  haystackMessages: number
  charsPerMessage: number
  /** Tokamak 看到的"假"上下文窗口（mock/real 两种模式下一致） */
  contextWindowSize: number
  /** 模型的 max output tokens——同时决定 effectiveWindow */
  maxOutputTokens: number
  /** maxCompactOutputTokens——小于这个值才能不被 threshold calc 反向撑破 */
  maxCompactOutputTokens: number
  bufferTokens: number
  /** SummaryMemoryStrategy 触发阈值——保持和 Tokamak 阈值同一量级 */
  summaryMaxTokens: number
}

/**
 * 计算出的实际阈值（方便阅读 config 时快速心算）：
 *   threshold = contextWindowSize - min(maxOut, maxCompactOut) - bufferTokens
 *
 * 注意 maxOutputTokens 一定要足够大（~1500+），否则 full_compact 生成的 summary
 * 会被截断到放不下关键信息，导致下游 needle 丢失。这是之前 0% 准确率的坑。
 */
const MOCK_SCALES: ScaleConfig[] = [
  { label: '~2k tokens',  haystackMessages: 20,  charsPerMessage: 400, contextWindowSize: 4_500,  maxOutputTokens: 1_500, maxCompactOutputTokens: 1_500, bufferTokens: 1_000, summaryMaxTokens: 1_500 },
  { label: '~6k tokens',  haystackMessages: 60,  charsPerMessage: 400, contextWindowSize: 7_000,  maxOutputTokens: 1_500, maxCompactOutputTokens: 1_500, bufferTokens: 2_000, summaryMaxTokens: 3_500 },
  { label: '~20k tokens', haystackMessages: 200, charsPerMessage: 400, contextWindowSize: 13_000, maxOutputTokens: 1_500, maxCompactOutputTokens: 1_500, bufferTokens: 3_500, summaryMaxTokens: 8_000 },
  { label: '~50k tokens', haystackMessages: 500, charsPerMessage: 400, contextWindowSize: 21_000, maxOutputTokens: 1_500, maxCompactOutputTokens: 1_500, bufferTokens: 5_000, summaryMaxTokens: 14_000 },
]

const REAL_SCALES: ScaleConfig[] = [
  // ~10k 样本，threshold = 9k - 1.5k - 2k = 5.5k → 样本 10k > 5.5k → 触发一次压缩
  { label: '~10k tokens', haystackMessages: 100, charsPerMessage: 400, contextWindowSize: 9_000,  maxOutputTokens: 1_500, maxCompactOutputTokens: 1_500, bufferTokens: 2_000, summaryMaxTokens: 5_000 },
  // ~30k 样本，threshold = 20k - 1.5k - 3.5k = 15k → 样本 30k > 15k → 触发一次压缩
  { label: '~30k tokens', haystackMessages: 300, charsPerMessage: 400, contextWindowSize: 20_000, maxOutputTokens: 1_500, maxCompactOutputTokens: 1_500, bufferTokens: 3_500, summaryMaxTokens: 14_000 },
]
const REAL_SAMPLE_COUNT = 3

async function makeStrategyAdapter(
  mode: Mode,
  cfg: ScaleConfig,
  provider: Provider | null,
): Promise<BaseLLMAdapter> {
  if (mode === 'mock' || !provider) {
    return new BenchMockAdapter({
      contextWindow: cfg.contextWindowSize,
      maxOutputTokens: cfg.maxOutputTokens,
      maxCompactOutputTokens: cfg.maxCompactOutputTokens,
      summaryMode: 'smart',
    })
  }
  // Real 模式：真实 adapter 包一层 override，让 Tokamak 看到 scale 指定的"假"窗口
  const real = await provider.createAdapter()
  return new OverrideContextWindowAdapter(real, {
    contextWindowSize: cfg.contextWindowSize,
    maxOutputTokens: cfg.maxOutputTokens,
    maxCompactOutputTokens: cfg.maxCompactOutputTokens,
  })
}

function makeTokamak(
  adapter: BaseLLMAdapter,
  cfg: ScaleConfig,
  provider: Provider | null,
  /** 开启 incremental compact——multi-turn 基准下能大幅降低重复摘要成本 */
  enableIncremental = false,
): ContextWindowManager {
  return new ContextWindowManager({
    adapter,
    model: provider ? provider.model : 'bench-mock',
    autoCompact: true,
    microCompact: DEFAULT_MICROCOMPACT_CONFIG,
    compaction: { enableIncrementalCompact: enableIncremental },
    bufferTokens: cfg.bufferTokens,
    telemetry: (ev) => {
      if (ev.type === 'auto_compact_failed') {
        console.error(`  ⚠️  Tokamak compaction failed: ${ev.error}`)
      } else if (ev.type === 'full_compact') {
        console.error(
          `  ✓ Tokamak full_compact: ${ev.preCompactTokenCount} → ${ev.postCompactTokenCount} tokens`,
        )
      }
    },
  })
}

async function makeJudge(
  mode: Mode,
  provider: Provider | null,
): Promise<TaskJudge> {
  if (mode === 'mock' || !provider) return new OracleJudge()
  return provider.createJudge()
}

async function runScale(
  mode: Mode,
  cfg: ScaleConfig,
  provider: Provider | null,
): Promise<BenchmarkReport[]> {
  const sampleCount = mode !== 'mock' ? REAL_SAMPLE_COUNT : 20
  const samples = buildNeedleSamples({
    sampleCount,
    haystackMessages: cfg.haystackMessages,
    charsPerMessage: cfg.charsPerMessage,
    seed: 1,
  })
  const judge = await makeJudge(mode, provider)
  const query = () => 'What is the needle value?'

  const strategyAdapter = await makeStrategyAdapter(mode, cfg, provider)
  const tokamakManager = makeTokamak(strategyAdapter, cfg, provider)

  const strategies: ContextStrategy[] = [
    new NoopStrategy(),
    new TruncateStrategy(2, 10),
    new SummaryMemoryStrategy(
      strategyAdapter,
      { maxTokens: cfg.summaryMaxTokens, keepLastN: 6 },
    ),
    new TokamakStrategy(tokamakManager, `bench-${mode}-${cfg.label}`, 'tokamak'),
  ]

  const reports: BenchmarkReport[] = []
  let baseline: BenchmarkReport | undefined
  for (const strategy of strategies) {
    const r = await runBenchmark({
      strategy,
      task: cfg.label,
      samples,
      judge,
      query,
    })
    baseline ??= r
    reports.push(computeScoreRetention(r, baseline))
  }
  return reports
}

async function runMultiTurnBench(
  mode: Mode,
  provider: Provider | null,
): Promise<BenchmarkReport[]> {
  // Multi-turn 配置：10 轮对话，每轮累积增长
  // 初始 30 条消息，每轮追加 6 条 → 总 ~84 条 ≈ 21k tokens 的累积上下文
  const sampleCount = mode !== 'mock' ? 3 : 10
  const samples = buildMultiTurnSamples({
    sampleCount,
    turns: 10,
    initialMessages: 30,
    messagesPerTurn: 6,
    charsPerMessage: 400,
    seed: 7,
  })
  const judge = await makeJudge(mode, provider)
  const query = () => 'What is the needle value?'

  // Multi-turn 专用 scale：threshold = 7000 - 1500 - 1500 = 4000
  // 让 10 轮中大约触发 2-3 次压缩，而不是每轮都触发——这是之前 9 min/样本延迟的根因修复点
  const mtScale: ScaleConfig = {
    label: 'multi-turn',
    haystackMessages: 0,
    charsPerMessage: 0,
    contextWindowSize: 7_000,
    maxOutputTokens: 1_500,
    maxCompactOutputTokens: 1_500,
    bufferTokens: 1_500,
    summaryMaxTokens: 3_500,
  }

  const strategyAdapter = await makeStrategyAdapter(mode, mtScale, provider)
  // Tokamak 在 multi-turn 下开启 incremental compact——这是它的结构优势所在
  const tokamakManager = makeTokamak(strategyAdapter, mtScale, provider, true)

  const strategies: ContextStrategy[] = [
    new NoopStrategy(),
    new SummaryMemoryStrategy(
      strategyAdapter,
      { maxTokens: mtScale.summaryMaxTokens, keepLastN: 6 },
    ),
    new TokamakStrategy(tokamakManager, `multi-turn-${mode}`, 'tokamak (incremental)'),
  ]

  const reports: BenchmarkReport[] = []
  let baseline: BenchmarkReport | undefined
  for (const strategy of strategies) {
    const r = await runMultiTurnBenchmark({
      strategy,
      task: '10-turn conversation',
      samples,
      judge,
      query,
    })
    baseline ??= r
    reports.push(computeScoreRetention(r, baseline))
  }
  return reports
}

async function main(): Promise<void> {
  const mode = detectMode()
  const provider = await buildProvider(mode)
  const disclaimer = mode === 'mock' || !provider ? MOCK_DISCLAIMER : realDisclaimer(provider)
  const scales = mode === 'mock' ? MOCK_SCALES : REAL_SCALES

  console.log(disclaimer)
  if (provider) {
    const estCalls = scales.length * REAL_SAMPLE_COUNT * 4 + 3 * 10 * 3
    console.log(`    Estimated API calls: ~${estCalls} (single-turn + multi-turn)`)
  }
  console.log()

  const allReports: BenchmarkReport[] = []
  for (const scale of scales) {
    console.log(`── Single-turn scale: ${scale.label} ${'─'.repeat(Math.max(0, 50 - scale.label.length))}`)
    const reports = await runScale(mode, scale, provider)
    allReports.push(...reports)
    console.log(formatReport(reports))
    console.log()
  }

  console.log(`── Multi-turn conversation (10 turns, incremental compaction test) ──`)
  const mtReports = await runMultiTurnBench(mode, provider)
  allReports.push(...mtReports)
  console.log(formatReport(mtReports))
  console.log()

  // 趋势表
  console.log('── Scaling trend: avg_score × context_size ' + '─'.repeat(26))
  const strategyNames = Array.from(new Set(allReports.map((r) => r.strategy)))
  const scaleLabels = scales.map((s) => s.label)
  const trendHeader = ['strategy', ...scaleLabels]
  const trendRows = strategyNames.map((name) => {
    const cells = [name]
    for (const label of scaleLabels) {
      const r = allReports.find((x) => x.strategy === name && x.task === label)
      cells.push(r ? r.aggregate.avgScore.toFixed(3) : '—')
    }
    return cells
  })
  const widths = trendHeader.map((h, i) =>
    Math.max(h.length, ...trendRows.map((row) => (row[i] ?? '').length)),
  )
  const pad = (s: string, i: number) => s.padEnd(widths[i] ?? 0)
  const fmtRow = (r: string[]) => '| ' + r.map((c, i) => pad(c, i)).join(' | ') + ' |'
  const sep = '|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|'
  console.log([fmtRow(trendHeader), sep, ...trendRows.map(fmtRow)].join('\n'))
  console.log()

  // JSON 落盘
  const outDir = resolve(process.cwd(), 'benchmarks/reports')
  mkdirSync(outDir, { recursive: true })
  const outPath = resolve(
    outDir,
    `${mode}-niah-${new Date().toISOString().slice(0, 10)}.json`,
  )
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        kind: mode === 'mock' ? 'synthetic-smoke' : 'real-llm',
        disclaimer,
        generatedAt: new Date().toISOString(),
        reports: allReports.map((r) => ({
          ...r,
          aggregate: { ...r.aggregate, estimatedCostUsd: estimateCost(r) },
        })),
      },
      null,
      2,
    ),
  )
  console.log(`📄 JSON report written to ${outPath}`)
  console.log()
  console.log(disclaimer)

  if (mode === 'mock') {
    console.log()
    console.log('💡 To run against a real LLM API (pick one):')
    console.log('     DEEPSEEK_API_KEY=sk-...  TOKAMAK_BENCH_REAL=1 pnpm bench   # 💰 cheapest, ~$0.27/Mtok')
    console.log('     ANTHROPIC_API_KEY=sk-... TOKAMAK_BENCH_REAL=1 pnpm bench   # Claude Haiku, ~$0.80/Mtok')
    console.log('     OPENAI_API_KEY=sk-...    TOKAMAK_BENCH_REAL=1 pnpm bench   # gpt-4o-mini, ~$0.15/Mtok')
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
