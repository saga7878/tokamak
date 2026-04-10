/**
 * Tokamak Phase 2.5 benchmark entry.
 *
 * 任务：
 *   1. LOCOMO 自由文本（Mem0 主场，LLM-as-judge 打分）
 *   2. LOCOMO-MC10 多选题（确定性精确匹配打分，sanity check）
 *   3. 结构化保真——JSON recall（Tokamak 主场）
 *   4. 结构化保真——代码签名 recall（Tokamak 主场）
 *
 * 策略：
 *   - noop                    （透传，作为 token 成本上限基线）
 *   - truncate(2,10)          （朴素 head+tail 截断，作为最差准确率基线）
 *   - summary-memory          （LangChain ConversationSummaryBufferMemory 等价）
 *   - tokamak                 （我们的被测库）
 *   - mem0                    （检索式 memory layer，业界明星）
 *
 * 模式：
 *   mock          — 不调任何真实 LLM，跑一个 fake chat model 验证 pipeline
 *   real-deepseek — DeepSeek V3 via OpenAI compat（默认推荐）
 *   real-openai   — gpt-4o-mini
 *   real-claude   — claude-haiku-4-5
 *
 * 必需 env vars（real 模式）：
 *   TOKAMAK_BENCH_REAL=1
 *   DEEPSEEK_API_KEY 或 OPENAI_API_KEY 或 ANTHROPIC_API_KEY
 *   OPENAI_EMBED_API_KEY  （用于 Mem0 的 embedder）
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { ChatOpenAI } from '@langchain/openai'
import { ChatAnthropic } from '@langchain/anthropic'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'

import { ContextWindowManager } from '../src/middleware/context-manager.js'
import { DEFAULT_MICROCOMPACT_CONFIG } from '../src/types/compaction.js'
import type { ModelContextConfig } from '../src/types/context.js'

import { LangChainProviderAdapter } from './harness/langchain-provider-adapter.js'
import {
  LocomoFreetextJudge,
  LocomoMC10Judge,
  StructuredFidelityJudge,
} from './harness/langchain-judge.js'
import { runBenchmark, computeScoreRetention } from './harness/runner.js'

import { NoopStrategy } from './strategies/noop.js'
import { TruncateStrategy } from './strategies/truncate.js'
import { SummaryMemoryStrategy } from './strategies/summary-memory.js'
import { TokamakStrategy } from './strategies/tokamak.js'
import { Mem0Strategy, createMem0Instance } from './strategies/mem0.js'

import { buildLocomoFreetextSamples } from './tasks/locomo-freetext.js'
import {
  buildLocomoMC10Samples,
  downloadMC10Slim,
} from './tasks/locomo-mc10.js'
import {
  buildJsonRecallSamples,
  buildCodeSignatureSamples,
} from './tasks/structured-fidelity.js'

import type {
  BenchmarkReport,
  BenchmarkSample,
  ContextStrategy,
  TaskJudge,
} from './harness/types.js'

// ── Config ────────────────────────────────────────────────────────────────

type Mode = 'mock' | 'real-deepseek' | 'real-openai' | 'real-claude'

interface Provider {
  label: string
  modelName: string
  /** Tokamak 看到的"假"模型能力——保证多 provider 下 threshold 计算一致 */
  modelConfig: ModelContextConfig
  bufferTokens: number
  pricePerMTokInput: number
  pricePerMTokOutput: number
  /** Embedder 配置——Mem0 用 */
  embedderApiKey: string
  embedderModel: string
  embedderBaseURL?: string | undefined
  buildChatModel(): BaseChatModel
}

function detectMode(): Mode {
  const optedIn = process.env['TOKAMAK_BENCH_REAL'] === '1'
  if (!optedIn) return 'mock'
  if (process.env['DEEPSEEK_API_KEY']) return 'real-deepseek'
  if (process.env['ANTHROPIC_API_KEY']) return 'real-claude'
  if (process.env['OPENAI_API_KEY']) return 'real-openai'
  return 'mock'
}

/** 共用的"假"模型容量——所有 provider 都对齐到这一组数字，保证对比公平 */
const SHARED_MODEL_CONFIG: ModelContextConfig = {
  contextWindowSize: 32_000,
  maxOutputTokens: 1_500,
  maxCompactOutputTokens: 1_500,
}
// 默认 bufferTokens = 22500，阈值 = 32k - 1.5k - 22.5k = 8k，
// 与 summary-memory 的 maxTokens=8000 对齐，保证两者在同一"压缩触发点"上公平对比。
// 旧值 4000（阈值 26.5k）只在 agent loop 类长上下文场景合理；
// 对长对话问答场景 lost-in-the-middle 会吃亏——详见 docs/benchmark-report.md §5。
// 可通过环境变量 TOKAMAK_BENCH_BUFFER_TOKENS 覆盖。
const SHARED_BUFFER_TOKENS = Number(
  process.env['TOKAMAK_BENCH_BUFFER_TOKENS'] ?? 22_500,
)

function buildProvider(mode: Mode): Provider | null {
  if (mode === 'mock') return null

  const embedderApiKey = process.env['OPENAI_EMBED_API_KEY'] ?? process.env['OPENAI_API_KEY'] ?? ''
  if (!embedderApiKey) {
    throw new Error(
      'Mem0 requires an OpenAI embedding key. Set OPENAI_EMBED_API_KEY or OPENAI_API_KEY.',
    )
  }
  const embedderModel = process.env['OPENAI_EMBED_MODEL'] ?? 'text-embedding-3-large'
  const embedderBaseURL = process.env['OPENAI_EMBED_BASE_URL']

  if (mode === 'real-deepseek') {
    return {
      label: 'deepseek',
      modelName: process.env['DEEPSEEK_MODEL'] ?? 'deepseek-v3',
      modelConfig: SHARED_MODEL_CONFIG,
      bufferTokens: SHARED_BUFFER_TOKENS,
      pricePerMTokInput: 0.27,
      pricePerMTokOutput: 1.1,
      embedderApiKey,
      embedderModel,
      embedderBaseURL,
      buildChatModel: () =>
        new ChatOpenAI({
          model: process.env['DEEPSEEK_MODEL'] ?? 'deepseek-v3',
          apiKey: process.env['DEEPSEEK_API_KEY'] ?? '',
          configuration: {
            baseURL:
              process.env['DEEPSEEK_BASE_URL'] ?? 'https://api.deepseek.com/v1',
            timeout: 60_000,
          },
          temperature: 0,
          maxTokens: 1500,
          maxRetries: 3,
        }),
    }
  }

  if (mode === 'real-openai') {
    return {
      label: 'openai',
      modelName: 'gpt-4o-mini',
      modelConfig: SHARED_MODEL_CONFIG,
      bufferTokens: SHARED_BUFFER_TOKENS,
      pricePerMTokInput: 0.15,
      pricePerMTokOutput: 0.6,
      embedderApiKey,
      embedderModel,
      embedderBaseURL,
      buildChatModel: () =>
        new ChatOpenAI({
          model: 'gpt-4o-mini',
          apiKey: process.env['OPENAI_API_KEY'] ?? '',
          temperature: 0,
          maxTokens: 1500,
        }),
    }
  }

  // real-claude
  return {
    label: 'claude',
    modelName: 'claude-haiku-4-5',
    modelConfig: SHARED_MODEL_CONFIG,
    bufferTokens: SHARED_BUFFER_TOKENS,
    pricePerMTokInput: 0.8,
    pricePerMTokOutput: 4.0,
    embedderApiKey,
    embedderModel,
    embedderBaseURL,
    buildChatModel: () =>
      new ChatAnthropic({
        model: 'claude-haiku-4-5',
        apiKey: process.env['ANTHROPIC_API_KEY'] ?? '',
        maxTokens: 1500,
        temperature: 0,
      }),
  }
}

// ── Cost tracking ─────────────────────────────────────────────────────────

interface CostTracker {
  byStrategy: Map<string, { inputTokens: number; outputTokens: number; calls: number }>
  byPhase: Map<string, { inputTokens: number; outputTokens: number; calls: number }>
}

function newCostTracker(): CostTracker {
  return { byStrategy: new Map(), byPhase: new Map() }
}

function recordUsage(
  tracker: CostTracker,
  strategyKey: string,
  phase: string,
  inputTokens: number,
  outputTokens: number,
): void {
  const cur = tracker.byStrategy.get(strategyKey) ?? {
    inputTokens: 0,
    outputTokens: 0,
    calls: 0,
  }
  cur.inputTokens += inputTokens
  cur.outputTokens += outputTokens
  cur.calls += 1
  tracker.byStrategy.set(strategyKey, cur)

  const phaseKey = `${strategyKey}/${phase}`
  const phaseCur = tracker.byPhase.get(phaseKey) ?? {
    inputTokens: 0,
    outputTokens: 0,
    calls: 0,
  }
  phaseCur.inputTokens += inputTokens
  phaseCur.outputTokens += outputTokens
  phaseCur.calls += 1
  tracker.byPhase.set(phaseKey, phaseCur)
}

function totalCost(tracker: CostTracker, provider: Provider): number {
  let inTok = 0
  let outTok = 0
  for (const v of tracker.byStrategy.values()) {
    inTok += v.inputTokens
    outTok += v.outputTokens
  }
  return (
    (inTok / 1_000_000) * provider.pricePerMTokInput +
    (outTok / 1_000_000) * provider.pricePerMTokOutput
  )
}

// ── Strategy bundle ───────────────────────────────────────────────────────

interface StrategyBundle {
  strategies: ContextStrategy[]
  /** Mem0 实例的 ingest 缓存——可在多个 task 间复用 */
  mem0IngestCache: Set<string>
}

function buildStrategies(
  provider: Provider | null,
  chatModel: BaseChatModel,
  mem0ChatModelRaw: BaseChatModel,
  tracker: CostTracker,
): StrategyBundle {
  // 给 Tokamak 用的 LangChain adapter（usage 计入 'tokamak' 桶）
  const tokamakAdapter = new LangChainProviderAdapter({
    chatModel,
    modelLabel: provider?.label ?? 'mock',
    modelConfig: provider?.modelConfig ?? SHARED_MODEL_CONFIG,
    onUsage: ({ inputTokens, outputTokens }) =>
      recordUsage(tracker, 'tokamak', 'compact', inputTokens, outputTokens),
  })

  // SummaryMemory 也用 LangChain adapter，独立计 usage
  const summaryAdapter = new LangChainProviderAdapter({
    chatModel,
    modelLabel: provider?.label ?? 'mock',
    modelConfig: provider?.modelConfig ?? SHARED_MODEL_CONFIG,
    onUsage: ({ inputTokens, outputTokens }) =>
      recordUsage(tracker, 'summary-memory', 'compact', inputTokens, outputTokens),
  })

  // Mem0 用独立的 chatModel 实例——我们 monkey-patch 它的 _generate 来剥 markdown fences
  // 并独立计 usage。不污染 tokamak/summary-memory 共享的 chatModel
  const mem0ChatModel = wrapChatModelForUsage(
    mem0ChatModelRaw,
    (u) => recordUsage(tracker, 'mem0', 'internal', u.inputTokens, u.outputTokens),
    { stripFences: true },
  )

  let mem0Strategy: ContextStrategy | null = null
  const mem0IngestCache = new Set<string>()
  if (provider !== null) {
    try {
      const memory = createMem0Instance({
        chatModel: mem0ChatModel,
        embedder: {
          apiKey: provider.embedderApiKey,
          model: provider.embedderModel,
          dimensions: 3072,
          ...(provider.embedderBaseURL ? { baseURL: provider.embedderBaseURL } : {}),
        },
      })
      mem0Strategy = new Mem0Strategy({
        memory,
        ingestedSampleIds: mem0IngestCache,
        searchLimit: 10,
      })
    } catch (err) {
      console.error('  ⚠️  Mem0 init failed, skipping mem0 strategy:', err instanceof Error ? err.message : err)
    }
  }

  // Tokamak 主中间件——LCAdapter + 共享 modelConfig
  const tokamakManager = new ContextWindowManager({
    adapter: tokamakAdapter,
    model: provider?.modelName ?? 'mock',
    autoCompact: true,
    microCompact: DEFAULT_MICROCOMPACT_CONFIG,
    // messagesToKeepCount: 6 —— 全量压缩后保留最后 6 条原文 tail。
    // 默认是 0（Claude Code agent 场景），但对长对话+精确召回场景必须保留 tail，
    // 否则 summary 抽象化会丢掉末尾细节。参见 docs/benchmark-report.md §5.3。
    compaction: {
      enableIncrementalCompact: false,
      fullCompact: { messagesToKeepCount: 6 },
    },
    bufferTokens: provider?.bufferTokens ?? SHARED_BUFFER_TOKENS,
  })

  const allStrategies: ContextStrategy[] = [
    new NoopStrategy(),
    new TruncateStrategy(2, 10),
    new SummaryMemoryStrategy(
      summaryAdapter,
      { maxTokens: 8000, keepLastN: 6 },
      'summary-memory (LangChain-equiv)',
    ),
    new TokamakStrategy(tokamakManager, 'phase25', 'tokamak'),
  ]
  if (mem0Strategy !== null) allStrategies.push(mem0Strategy)

  // TOKAMAK_BENCH_STRATEGIES=noop,tokamak,summary-memory 可以只跑某个子集
  const stratFilter = process.env['TOKAMAK_BENCH_STRATEGIES']
  let strategies = allStrategies
  if (stratFilter !== undefined && stratFilter.length > 0) {
    const keep = new Set(stratFilter.split(',').map((s) => s.trim()))
    strategies = allStrategies.filter((s) => {
      for (const k of keep) if (s.name.includes(k)) return true
      return false
    })
  }

  return { strategies, mem0IngestCache }
}

/**
 * 包一层 chat model 把 invoke 的 usage_metadata 转给回调。
 * Mem0 直接持有 chatModel 实例时，我们就能借此抓到它的内部 LLM 调用。
 */
/** 剥掉模型返回的 markdown 代码块（\`\`\`json ... \`\`\`）——DeepSeek-V3 会包这层 */
function stripMarkdownFences(text: string): string {
  return text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '').trim()
}

function wrapChatModelForUsage(
  inner: BaseChatModel,
  onUsage: (u: { inputTokens: number; outputTokens: number }) => void,
  opts: { stripFences?: boolean } = {},
): BaseChatModel {
  // 直接 monkey-patch _generate——这是 BaseChatModel.invoke / batch / withStructuredOutput
  // 所有路径最终都会调用的底层方法。这样即便 Mem0 用 withStructuredOutput 创建新 runnable，
  // 底层还是会走到我们 patch 过的 _generate，fences 剥离就能在源头生效。
  const anyModel = inner as unknown as {
    _generate: (messages: unknown[], options: unknown, runManager?: unknown) => Promise<{
      generations: Array<{ text?: string; message?: { content?: unknown } }>
      llmOutput?: { tokenUsage?: { promptTokens?: number; completionTokens?: number } }
    }>
  }
  const origGenerate = anyModel._generate.bind(anyModel)
  anyModel._generate = async (messages, options, runManager) => {
    const result = await origGenerate(messages, options, runManager)

    // usage 汇报
    const usage = result.llmOutput?.tokenUsage
    if (usage) {
      onUsage({
        inputTokens: usage.promptTokens ?? 0,
        outputTokens: usage.completionTokens ?? 0,
      })
    }

    // 源头剥 markdown fences——所有下游解析都会受益
    if (opts.stripFences) {
      for (const gen of result.generations) {
        if (typeof gen.text === 'string') {
          gen.text = stripMarkdownFences(gen.text)
        }
        if (gen.message && typeof gen.message.content === 'string') {
          gen.message.content = stripMarkdownFences(gen.message.content)
        }
      }
    }
    return result
  }
  return inner
}

// ── Runner ────────────────────────────────────────────────────────────────

interface TaskRunResult {
  taskName: string
  reports: BenchmarkReport[]
}

async function runTask(
  taskName: string,
  samples: BenchmarkSample[],
  judge: TaskJudge,
  bundle: StrategyBundle,
  query: (sample: BenchmarkSample) => string,
): Promise<TaskRunResult> {
  console.log(`\n── Task: ${taskName} ${'─'.repeat(Math.max(0, 60 - taskName.length))}`)
  console.log(`   Samples: ${samples.length}`)
  const reports: BenchmarkReport[] = []
  let baseline: BenchmarkReport | undefined
  for (const strategy of bundle.strategies) {
    process.stdout.write(`   ${strategy.name.padEnd(40)} ... `)
    const t0 = Date.now()
    // mem0 有全局状态（memory store）必须串行；
    // tokamak 内部有 CompactionSession/async scheduler 共享状态，降到 2 更稳；
    // 其余无状态策略可以并发 5 个样本
    const concurrency = strategy.name.includes('mem0')
      ? 1
      : strategy.name.includes('tokamak')
        ? 2
        : 5
    const r = await runBenchmark({ strategy, task: taskName, samples, judge, query, concurrency })
    baseline ??= r
    const withRet = computeScoreRetention(r, baseline)
    reports.push(withRet)
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1)
    console.log(
      `score=${withRet.aggregate.avgScore.toFixed(3)}  tokens=${withRet.aggregate.totalTokensAfter}  ${elapsed}s`,
    )
  }
  return { taskName, reports }
}

async function main(): Promise<void> {
  const mode = detectMode()
  const provider = buildProvider(mode)

  console.log('═'.repeat(72))
  console.log('Tokamak Phase 2.5 Benchmark — LOCOMO + Mem0 + LangChain')
  console.log('═'.repeat(72))
  if (provider) {
    console.log(`Mode:        REAL (${provider.label} / ${provider.modelName})`)
    console.log(`Embedder:    ${provider.embedderModel} (OpenAI)`)
    console.log(`Pricing:     $${provider.pricePerMTokInput}/Mtok in, $${provider.pricePerMTokOutput}/Mtok out`)
  } else {
    console.log('Mode:        MOCK (no real API calls; pipeline smoke test only)')
  }
  console.log('Strategies:  noop, truncate, summary-memory, tokamak, mem0')
  console.log('Tasks:       LOCOMO free-text · LOCOMO-MC10 · structured fidelity (json + code)')
  console.log('═'.repeat(72))

  if (mode === 'mock') {
    // Mock 模式不调真实 LLM——只做"数据加载 + 样本构造"的 dry-run 验证，
    // 用来在花真钱跑 real 模式之前确认整个 pipeline 没毛病
    console.log('\n📋 Mock mode: dry-run pipeline validation (no LLM calls, no $)')
    console.log('   Validating data loaders + sample builders...')

    // MC10 下载可能因为 HuggingFace 连接问题失败——dry-run 不致命，跳过即可
    let mc10Available = false
    try {
      await downloadMC10Slim()
      mc10Available = true
    } catch (err) {
      console.log(
        `\n   ⚠️  MC10 download failed (${err instanceof Error ? err.message : err})`,
      )
      console.log('   ⚠️  Tip: set HF_ENDPOINT=https://hf-mirror.com to use the China mirror')
      console.log('   ⚠️  Continuing dry-run without MC10...')
    }

    console.log('\n   ┌─ LOCOMO free-text loader')
    const ft = buildLocomoFreetextSamples({ sampleCount: 10, stratifyByType: true, seed: 7 })
    console.log(`   │  built ${ft.length} samples`)
    console.log(`   │  first sample id: ${ft[0]?.id}`)
    console.log(`   │  first sample messages: ${ft[0]?.messages.length}`)
    console.log(`   │  first sample expected: ${ft[0]?.expected}`)
    console.log(`   │  category distribution:`)
    const ftCats = new Map<string, number>()
    for (const s of ft) {
      const c = (s.meta?.['category'] as string) ?? 'unknown'
      ftCats.set(c, (ftCats.get(c) ?? 0) + 1)
    }
    for (const [k, v] of ftCats) console.log(`   │    ${k}: ${v}`)

    if (mc10Available) {
      console.log('\n   ┌─ LOCOMO MC10 loader')
      const mc = buildLocomoMC10Samples({ sampleCount: 10, stratifyByType: true, seed: 7 })
      console.log(`   │  built ${mc.length} samples`)
      console.log(`   │  first sample id: ${mc[0]?.id}`)
      console.log(`   │  first sample expected: ${mc[0]?.expected}`)
      console.log(`   │  first sample question: ${(mc[0]?.meta?.['question'] as string)?.slice(0, 60)}...`)
    } else {
      console.log('\n   ┌─ LOCOMO MC10 loader  [skipped — MC10 unavailable]')
    }

    console.log('\n   ┌─ JSON recall loader')
    const json = buildJsonRecallSamples({
      sampleCount: 5,
      fillerMessages: 10,
      charsPerFiller: 200,
      seed: 7,
    })
    console.log(`   │  built ${json.length} samples`)
    console.log(`   │  first sample messages: ${json[0]?.messages.length}`)
    console.log(`   │  first sample expected: ${json[0]?.expected}`)

    console.log('\n   ┌─ Code signature loader')
    const code = buildCodeSignatureSamples({
      sampleCount: 5,
      fillerMessages: 10,
      charsPerFiller: 200,
      seed: 7,
    })
    console.log(`   │  built ${code.length} samples`)
    console.log(`   │  first sample messages: ${code[0]?.messages.length}`)
    console.log(`   │  first sample expected: ${code[0]?.expected?.slice(0, 80)}...`)

    console.log('\n✅ Pipeline dry-run successful. Ready for real run:')
    console.log('   DEEPSEEK_API_KEY=sk-... OPENAI_EMBED_API_KEY=sk-... TOKAMAK_BENCH_REAL=1 pnpm bench')
    console.log('\n   For the legacy synthetic NIAH benchmark, use: pnpm bench:niah')
    return
  }
  if (provider === null) {
    throw new Error('Provider build failed')
  }

  // 一次性下载 LOCOMO MC10 slim file（如果还没下）
  console.log('\nPreparing data...')
  let mc10Available = false
  try {
    await downloadMC10Slim()
    mc10Available = true
  } catch (err) {
    console.log(
      `⚠️  MC10 download failed: ${err instanceof Error ? err.message : err}`,
    )
    console.log('   Tip: HF_ENDPOINT=https://hf-mirror.com pnpm bench  (use mirror)')
    console.log('   Continuing without MC10 task...')
  }

  const tracker = newCostTracker()
  const chatModel = provider.buildChatModel()
  // Mem0 用一个独立的 chatModel 实例——因为我们要 monkey-patch 它的 _generate 来剥 markdown
  // fences（DeepSeek-V3 会包 ```json 前后缀），这个 patch 只能作用在 Mem0 自己的实例上，
  // 不能污染 tokamak/summary-memory 共享的 chatModel（否则 usage 归属会串）
  const mem0OwnChatModel = provider.buildChatModel()
  const bundle = buildStrategies(provider, chatModel, mem0OwnChatModel, tracker)

  // ── 构造 4 个任务 ───────────────────────────────────────────────
  const SAMPLES_FREETEXT = Number(process.env['TOKAMAK_BENCH_SAMPLES_FREETEXT'] ?? 100)
  const SAMPLES_MC10 = Number(process.env['TOKAMAK_BENCH_SAMPLES_MC10'] ?? 50)
  const SAMPLES_FIDELITY = Number(process.env['TOKAMAK_BENCH_SAMPLES_FIDELITY'] ?? 50)

  const freetextSamples = buildLocomoFreetextSamples({
    sampleCount: SAMPLES_FREETEXT,
    stratifyByType: true,
    seed: 7,
  })
  const mc10Samples = mc10Available
    ? buildLocomoMC10Samples({
        sampleCount: SAMPLES_MC10,
        stratifyByType: true,
        seed: 7,
      })
    : []
  const jsonSamples = buildJsonRecallSamples({
    sampleCount: SAMPLES_FIDELITY,
    fillerMessages: 30,
    charsPerFiller: 300,
    seed: 7,
  })
  const codeSamples = buildCodeSignatureSamples({
    sampleCount: SAMPLES_FIDELITY,
    fillerMessages: 30,
    charsPerFiller: 300,
    seed: 7,
  })

  // sample lookup（MC10 judge 需要）
  const mc10Lookup = new Map<string, BenchmarkSample>(
    mc10Samples.map((s) => [s.id, s]),
  )

  // judges
  const freetextJudge = new LocomoFreetextJudge(chatModel, (u) =>
    recordUsage(tracker, 'judge', u.phase, u.inputTokens, u.outputTokens),
  )
  const mc10Judge = new LocomoMC10Judge(chatModel, mc10Lookup, (u) =>
    recordUsage(tracker, 'judge', u.phase, u.inputTokens, u.outputTokens),
  )
  const fidelityJudge = new StructuredFidelityJudge(chatModel, (u) =>
    recordUsage(tracker, 'judge', u.phase, u.inputTokens, u.outputTokens),
  )

  // ── 跑任务 ──────────────────────────────────────────────────────
  // TOKAMAK_BENCH_TASKS=mc10 可以只跑某些子任务
  // 合法短名：freetext / mc10 / json / code（逗号分隔，留空则跑全部）
  const taskFilterRaw = process.env['TOKAMAK_BENCH_TASKS']
  const taskFilter: Set<string> | null =
    taskFilterRaw !== undefined && taskFilterRaw.length > 0
      ? new Set(taskFilterRaw.split(',').map((t) => t.trim()))
      : null
  const shouldRun = (short: string): boolean =>
    taskFilter === null || taskFilter.has(short)

  const allTasks: TaskRunResult[] = []

  if (shouldRun('freetext')) {
    allTasks.push(
      await runTask(
        'LOCOMO free-text (Mem0 home turf)',
        freetextSamples,
        freetextJudge,
        bundle,
        (s) => (s.meta?.['question'] as string) ?? '',
      ),
    )
  }

  if (shouldRun('mc10') && mc10Available) {
    allTasks.push(
      await runTask(
        'LOCOMO-MC10 (deterministic sanity)',
        mc10Samples,
        mc10Judge,
        bundle,
        (s) => s.id, // judge 用 sampleId 取 question + choices
      ),
    )
  }

  if (shouldRun('json')) {
    allTasks.push(
      await runTask(
        'Structured fidelity — JSON recall (Tokamak home turf)',
        jsonSamples,
        fidelityJudge,
        bundle,
        (s) => (s.meta?.['question'] as string) ?? '',
      ),
    )
  }

  if (shouldRun('code')) {
    allTasks.push(
      await runTask(
        'Structured fidelity — code signature (Tokamak home turf)',
        codeSamples,
        fidelityJudge,
        bundle,
        (s) => (s.meta?.['question'] as string) ?? '',
      ),
    )
  }

  // ── 报告 ────────────────────────────────────────────────────────
  console.log('\n' + '═'.repeat(72))
  console.log('Final summary')
  console.log('═'.repeat(72))

  // 跨 task 的策略 × 任务网格
  const strategyNames = Array.from(
    new Set(allTasks.flatMap((t) => t.reports.map((r) => r.strategy))),
  )
  const taskNames = allTasks.map((t) => t.taskName)

  console.log('\nAccuracy grid (avg_score):')
  printGrid(
    ['strategy', ...taskNames],
    strategyNames.map((name) => [
      name,
      ...allTasks.map((t) => {
        const r = t.reports.find((x) => x.strategy === name)
        return r ? r.aggregate.avgScore.toFixed(3) : '—'
      }),
    ]),
  )

  console.log('\nToken usage grid (totalTokensAfter):')
  printGrid(
    ['strategy', ...taskNames],
    strategyNames.map((name) => [
      name,
      ...allTasks.map((t) => {
        const r = t.reports.find((x) => x.strategy === name)
        return r ? r.aggregate.totalTokensAfter.toString() : '—'
      }),
    ]),
  )

  console.log('\nCost by strategy bucket (real DeepSeek pricing):')
  const costRows: string[][] = []
  for (const [k, v] of tracker.byStrategy.entries()) {
    const cost =
      (v.inputTokens / 1_000_000) * provider.pricePerMTokInput +
      (v.outputTokens / 1_000_000) * provider.pricePerMTokOutput
    costRows.push([
      k,
      v.calls.toString(),
      v.inputTokens.toString(),
      v.outputTokens.toString(),
      `$${cost.toFixed(4)}`,
    ])
  }
  printGrid(['bucket', 'calls', 'in_tokens', 'out_tokens', 'cost'], costRows)

  const grandTotal = totalCost(tracker, provider)
  console.log(`\nGrand total cost: $${grandTotal.toFixed(4)}`)

  // ── JSON 落盘 ──────────────────────────────────────────────────
  const outDir = resolve(process.cwd(), 'benchmarks/reports')
  mkdirSync(outDir, { recursive: true })
  const date = new Date().toISOString().slice(0, 10)
  // 支持自定义 suffix 区分 subrun（比如只补跑 MC10 的 fix 验证）
  const suffix = process.env['TOKAMAK_BENCH_REPORT_SUFFIX']
  const suffixPart = suffix !== undefined && suffix.length > 0 ? `-${suffix}` : ''
  const outPath = resolve(outDir, `phase25-${provider.label}-${date}${suffixPart}.json`)
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        kind: 'phase25',
        provider: provider.label,
        model: provider.modelName,
        embedder: provider.embedderModel,
        generatedAt: new Date().toISOString(),
        tasks: allTasks,
        usage: {
          byStrategy: Array.from(tracker.byStrategy.entries()).map(([k, v]) => ({ bucket: k, ...v })),
          byPhase: Array.from(tracker.byPhase.entries()).map(([k, v]) => ({ bucket: k, ...v })),
          totalCostUsd: grandTotal,
        },
        sampleCounts: {
          freetext: SAMPLES_FREETEXT,
          mc10: SAMPLES_MC10,
          fidelity: SAMPLES_FIDELITY,
        },
      },
      null,
      2,
    ),
  )
  console.log(`\n📄 JSON report → ${outPath}`)
}

// ── Pretty printing ───────────────────────────────────────────────────────

function printGrid(header: string[], rows: string[][]): void {
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)),
  )
  const pad = (s: string, i: number) => s.padEnd(widths[i] ?? 0)
  const fmt = (r: string[]) => '| ' + r.map((c, i) => pad(c, i)).join(' | ') + ' |'
  const sep = '|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|'
  console.log(fmt(header))
  console.log(sep)
  for (const r of rows) console.log(fmt(r))
}

// 防御：防止 runner 内单个 sample 的异步漏接导致整个进程崩掉
process.on('unhandledRejection', (reason) => {
  console.error('⚠️  unhandledRejection (non-fatal, continuing):', reason)
})

main().catch((err) => {
  console.error('benchmark failed:', err)
  process.exit(1)
})
