import type { NormalizedMessage } from '../../src/types/message.js'
import type { BenchmarkSample } from '../harness/types.js'

export interface NeedleOptions {
  sampleCount: number
  haystackMessages: number
  charsPerMessage: number
  /** 可选：给定 seed 以获得可复现结果 */
  seed?: number
}

/** 确定性伪随机数（mulberry32），避免依赖 Math.random 的不可复现性 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * 生成合成 Needle-in-a-Haystack 样本。
 *
 * 每个样本在 haystackMessages 条填充消息中随机一条里插入 `NEEDLE:secret-i-xxxx` 标记。
 * OracleJudge 会在策略输出里搜这个标记——能搜到就得 1 分，搜不到 0 分。
 * 这样策略"是否保留了关键信息"的能力就被量化成了一个分数。
 */
export function buildNeedleSamples(opts: NeedleOptions): BenchmarkSample[] {
  const rand = mulberry32(opts.seed ?? 42)
  const samples: BenchmarkSample[] = []
  for (let i = 0; i < opts.sampleCount; i++) {
    const needle = `secret-${i}-${Math.floor(rand() * 1e9).toString(36)}`
    const needleIdx = Math.floor(rand() * opts.haystackMessages)
    const messages: NormalizedMessage[] = []
    const filler = 'lorem ipsum '.repeat(Math.ceil(opts.charsPerMessage / 12))
    for (let j = 0; j < opts.haystackMessages; j++) {
      const content = j === needleIdx ? `${filler} NEEDLE:${needle} ${filler}` : filler
      messages.push({
        uuid: `${i}-${j}`,
        role: j % 2 === 0 ? 'user' : 'assistant',
        content,
        timestamp: new Date(),
      })
    }
    samples.push({ id: `needle-${i}`, messages, expected: needle, meta: { needleIdx } })
  }
  return samples
}
