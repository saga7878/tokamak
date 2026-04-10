import type { NormalizedMessage } from '../../src/types/message.js'
import type { BenchmarkSample } from '../harness/types.js'

export interface MultiTurnOptions {
  sampleCount: number
  /** 每个样本的对话轮数；第 t 轮的消息数 = initialMessages + t × messagesPerTurn */
  turns: number
  initialMessages: number
  messagesPerTurn: number
  charsPerMessage: number
  /** 在哪一轮埋 needle（从 0 开始）；不指定则随机 */
  needleTurn?: number
  seed?: number
}

/** 单个 multi-turn 样本：存的是「每轮新增的消息列表」，runner 会按顺序累积 */
export interface MultiTurnSample extends BenchmarkSample {
  turns: NormalizedMessage[][]
}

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
 * 生成多轮对话样本。
 *
 * 这个任务模拟真实聊天应用的场景：
 *   Turn 0: 用户开场 + 背景资料（initialMessages 条消息）
 *   Turn 1..N: 每轮用户追问 + assistant 回复（messagesPerTurn 条消息/轮）
 *
 * 在某一轮里埋一个 NEEDLE 标记（比如 "my account number is NEEDLE:xxx"），
 * 然后在最后一轮结束后问：「needle 是什么？」
 *
 * 对比的是策略"从头到尾能不能记住"——这正是 Tokamak session 级 incremental
 * compact 设计初衷：它会复用上一轮的 summary，而不是每次重新摘要全文。
 */
export function buildMultiTurnSamples(opts: MultiTurnOptions): MultiTurnSample[] {
  const rand = mulberry32(opts.seed ?? 42)
  const samples: MultiTurnSample[] = []
  const filler = 'The company discussed strategy. Engineers wrote code. Users reported feedback. '
    .repeat(Math.ceil(opts.charsPerMessage / 80))

  for (let i = 0; i < opts.sampleCount; i++) {
    const needle = `secret-${i}-${Math.floor(rand() * 1e9).toString(36)}`
    const needleTurn = opts.needleTurn ?? Math.floor(rand() * opts.turns)

    const turns: NormalizedMessage[][] = []
    let uuidCounter = 0

    // Turn 0: 初始化上下文
    const initial: NormalizedMessage[] = []
    for (let j = 0; j < opts.initialMessages; j++) {
      const isNeedleMsg = needleTurn === 0 && j === Math.floor(opts.initialMessages / 2)
      initial.push({
        uuid: `${i}-t0-${uuidCounter++}`,
        role: j % 2 === 0 ? 'user' : 'assistant',
        content: isNeedleMsg ? `${filler} NEEDLE:${needle} ${filler}` : filler,
        timestamp: new Date(),
      })
    }
    turns.push(initial)

    // Turn 1..N: 后续对话
    for (let t = 1; t < opts.turns; t++) {
      const turnMessages: NormalizedMessage[] = []
      for (let j = 0; j < opts.messagesPerTurn; j++) {
        const isNeedleMsg = needleTurn === t && j === Math.floor(opts.messagesPerTurn / 2)
        turnMessages.push({
          uuid: `${i}-t${t}-${uuidCounter++}`,
          role: j % 2 === 0 ? 'user' : 'assistant',
          content: isNeedleMsg ? `${filler} NEEDLE:${needle} ${filler}` : filler,
          timestamp: new Date(),
        })
      }
      turns.push(turnMessages)
    }

    // messages 字段保存完整累积上下文（用于兼容单轮接口）
    const allMessages: NormalizedMessage[] = []
    for (const turn of turns) allMessages.push(...turn)

    samples.push({
      id: `multi-turn-${i}`,
      messages: allMessages,
      expected: needle,
      turns,
      meta: { needleTurn, totalTurns: opts.turns },
    })
  }

  return samples
}
