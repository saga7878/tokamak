/**
 * LOCOMO 自由文本问答任务——对标 Mem0 paper 的主跑分场地。
 *
 * 每条 qa 从 locomo10.json 里直接取，expected 是 qa.answer 的字符串形式。
 * 由于答案经常是模糊字符串（"7 May 2023" vs "May 7, 2023" vs 数字），
 * 下游必须用 LLM-as-judge 打分，不能用 exact match。
 *
 * Category 5（adversarial）默认跳过——它们没有 answer 只有 adversarial_answer
 * （即 naive 模型会被骗出来的错误答案），正确行为是 LLM 拒绝回答，
 * 这需要一套单独的"abstention 打分"逻辑，不在 Phase 2.5 范围内。
 */
import type { BenchmarkSample } from '../harness/types.js'
import {
  categoryName,
  flattenConversation,
  loadConversationIndex,
  mulberry32,
  shuffleInPlace,
  type LocomoCategoryName,
  type LocomoQA,
  type LocomoSample,
} from './locomo-loader.js'

export interface LocomoFreetextOptions {
  /** 从 1986 个可用问题中子采样多少个 */
  sampleCount: number
  /** 按 category 分层——保证 5 类问题分布均衡 */
  stratifyByType?: boolean
  /** 是否包含 adversarial 类问题（默认跳过） */
  includeAdversarial?: boolean
  /** 确定性种子 */
  seed?: number
}

interface LocomoQAEntry {
  sampleId: string
  qaIndex: number
  qa: LocomoQA
  categoryLabel: LocomoCategoryName
}

/** 枚举 locomo10.json 中所有 "可回答" 的 qa 条目 */
function enumerateAnswerableQAs(
  samples: Map<string, LocomoSample>,
  includeAdversarial: boolean,
): LocomoQAEntry[] {
  const entries: LocomoQAEntry[] = []
  for (const [sampleId, sample] of samples) {
    for (let i = 0; i < sample.qa.length; i++) {
      const qa = sample.qa[i]
      if (qa === undefined) continue
      const isAdv = qa.category === 5
      if (isAdv && !includeAdversarial) continue
      if (!isAdv && qa.answer === undefined) continue
      entries.push({
        sampleId,
        qaIndex: i,
        qa,
        categoryLabel: categoryName(qa.category),
      })
    }
  }
  return entries
}

function stratifiedPick(
  entries: LocomoQAEntry[],
  n: number,
  rand: () => number,
): LocomoQAEntry[] {
  const byCat = new Map<LocomoCategoryName, LocomoQAEntry[]>()
  for (const e of entries) {
    const bucket = byCat.get(e.categoryLabel)
    if (bucket === undefined) byCat.set(e.categoryLabel, [e])
    else bucket.push(e)
  }
  for (const bucket of byCat.values()) shuffleInPlace(bucket, rand)

  const cats = Array.from(byCat.keys())
  const out: LocomoQAEntry[] = []
  let idx = 0
  while (out.length < n) {
    let progressed = false
    for (let t = 0; t < cats.length && out.length < n; t++) {
      const key = cats[(t + idx) % cats.length]
      if (key === undefined) continue
      const bucket = byCat.get(key)
      if (bucket === undefined || bucket.length === 0) continue
      const next = bucket.pop()
      if (next !== undefined) {
        out.push(next)
        progressed = true
      }
    }
    if (!progressed) break
    idx += 1
  }
  return out
}

/**
 * 构造 LOCOMO 自由文本 BenchmarkSample 列表。
 *
 * - id: `${sample_id}_q${qaIndex}`（例如 "conv-26_q0"）
 * - messages: LOCOMO 完整会话按 session 顺序展平
 * - expected: qa.answer 的字符串化值（或 adversarial_answer，如果包含）
 * - meta: { category, question, isAdversarial, sampleId }
 */
export function buildLocomoFreetextSamples(
  opts: LocomoFreetextOptions,
): BenchmarkSample[] {
  const rand = mulberry32(opts.seed ?? 42)
  const convoIndex = loadConversationIndex()
  const includeAdv = opts.includeAdversarial === true
  const allEntries = enumerateAnswerableQAs(convoIndex, includeAdv)

  if (allEntries.length === 0) {
    throw new Error('[locomo-freetext] no answerable QAs found in locomo10.json')
  }

  const picked =
    opts.stratifyByType === true
      ? stratifiedPick(allEntries, opts.sampleCount, rand)
      : (() => {
          const shuffled = allEntries.slice()
          shuffleInPlace(shuffled, rand)
          return shuffled.slice(0, opts.sampleCount)
        })()

  // Conversation 展平缓存——同一段会话被多个 qa 复用
  const flattenedCache = new Map<string, ReturnType<typeof flattenConversation>>()

  const samples: BenchmarkSample[] = []
  for (const entry of picked) {
    const convo = convoIndex.get(entry.sampleId)
    if (convo === undefined) continue

    let messages = flattenedCache.get(entry.sampleId)
    if (messages === undefined) {
      messages = flattenConversation(convo)
      flattenedCache.set(entry.sampleId, messages)
    }

    const isAdversarial = entry.qa.category === 5
    const expected =
      entry.qa.answer !== undefined
        ? String(entry.qa.answer)
        : entry.qa.adversarial_answer ?? ''

    samples.push({
      id: `${entry.sampleId}_q${entry.qaIndex}`,
      messages,
      expected,
      meta: {
        category: entry.categoryLabel,
        question: entry.qa.question,
        isAdversarial,
        sampleId: entry.sampleId,
        evidence: entry.qa.evidence,
      },
    })
  }

  return samples
}

/**
 * 辅助导出：给定一个 sampleId 返回所有它的可回答 qa 索引——
 * 用于 LOCOMO 的 adversarial abstention benchmark（Phase 3+ 用）。
 */
export { enumerateAnswerableQAs }
