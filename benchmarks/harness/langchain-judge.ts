import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  type BaseMessage,
} from '@langchain/core/messages'
import type { NormalizedMessage } from '../../src/types/message.js'
import type { BenchmarkSample, TaskJudge } from './types.js'

const INVOKE_TIMEOUT_MS = 90_000

async function invokeWithTimeout(
  model: BaseChatModel,
  messages: BaseMessage[],
  opts: Record<string, unknown>,
): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`LLM invoke timed out after ${INVOKE_TIMEOUT_MS}ms`)),
      INVOKE_TIMEOUT_MS,
    )
  })
  try {
    return await Promise.race([model.invoke(messages, opts), timeoutPromise])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function toLC(m: NormalizedMessage): BaseMessage {
  const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')
  if (m.role === 'system') return new SystemMessage(text)
  if (m.role === 'assistant') return new AIMessage(text)
  return new HumanMessage(text)
}

function extractText(resp: unknown): string {
  if (resp === null || typeof resp !== 'object') return ''
  const content = (resp as { content?: unknown }).content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((b) => {
        if (typeof b === 'string') return b
        if (b && typeof b === 'object' && 'text' in b) {
          return String((b as { text: unknown }).text)
        }
        return ''
      })
      .join('')
  }
  return ''
}

function extractUsage(resp: unknown): { inputTokens: number; outputTokens: number } {
  const um = (resp as { usage_metadata?: { input_tokens?: number; output_tokens?: number } })
    .usage_metadata
  return {
    inputTokens: um?.input_tokens ?? 0,
    outputTokens: um?.output_tokens ?? 0,
  }
}

export interface UsageSink {
  (usage: { inputTokens: number; outputTokens: number; phase: 'answer' | 'judge' }): void
}

// ═══════════════════════════════════════════════════════════════════════════
// LOCOMO Free-text: answer generation + LLM-as-judge scoring
// ═══════════════════════════════════════════════════════════════════════════

/**
 * LOCOMO 自由文本答题 + LLM 判分器。
 *
 * 答题 prompt 采用 Mem0 LOCOMO audit 中发现的"公平"版本（Chain-of-thought，
 * 要求简洁回答）——既不偏袒 Mem0 的抽取式答案，也不偏袒 Tokamak 的原文式答案。
 *
 * 判分器用 LLM 判断 candidate 答案是否语义等价于 ground-truth。
 */
export class LocomoFreetextJudge implements TaskJudge {
  constructor(
    private readonly chatModel: BaseChatModel,
    private readonly onUsage?: UsageSink,
  ) {}

  async answer(messages: NormalizedMessage[], query: string): Promise<string> {
    const system = new SystemMessage(
      'You are answering questions about a long conversation or memory log. ' +
        'Read the provided context carefully. Think step by step about what it says, ' +
        'then output ONLY a short final answer on the last line after "Answer:". ' +
        'Keep the answer as concise as possible (a date, a name, a number, or a short phrase). ' +
        'If the context does not contain enough information to answer, respond with "not stated".',
    )
    const lcMessages: BaseMessage[] = [system, ...messages.map(toLC), new HumanMessage(query)]

    const resp = await invokeWithTimeout(this.chatModel, lcMessages, { maxTokens: 300 } as Record<
      string,
      unknown
    >)
    const usage = extractUsage(resp)
    this.onUsage?.({ ...usage, phase: 'answer' })

    const text = extractText(resp)
    // 解析出 "Answer: X" 部分；找不到就返回整段
    const match = text.match(/Answer:\s*(.+?)\s*$/i)
    if (match && match[1]) return match[1].trim()
    return text.trim()
  }

  async score(answer: string, expected: string): Promise<number> {
    return this.judgeAnswer(answer, expected)
  }

  private async judgeAnswer(candidate: string, groundTruth: string): Promise<number> {
    // 快路径：字符串完全一致或包含关系
    const c = candidate.trim().toLowerCase()
    const g = groundTruth.trim().toLowerCase()
    if (c.length === 0) return 0
    if (c === g) return 1
    if (c.includes(g) || g.includes(c)) return 1

    // 慢路径：LLM 判分
    const system = new SystemMessage(
      'You are a strict judge. Given a ground-truth answer and a candidate answer, ' +
        'decide whether the candidate is semantically equivalent to the ground-truth. ' +
        'Small differences in formatting, phrasing, date style, or word order should be ' +
        'considered equivalent. Numerical values must match. Respond with exactly ONE WORD: ' +
        '"YES" if equivalent, "NO" if not.',
    )
    const user = new HumanMessage(
      `Ground-truth: ${groundTruth}\nCandidate: ${candidate}\n\nAre these equivalent?`,
    )
    const resp = await invokeWithTimeout(this.chatModel, [system, user], { maxTokens: 10 } as Record<
      string,
      unknown
    >)
    const usage = extractUsage(resp)
    this.onUsage?.({ ...usage, phase: 'judge' })
    const text = extractText(resp).toUpperCase()
    return text.includes('YES') ? 1 : 0
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// MC10: answer selection (letter A-J) + exact index match
// ═══════════════════════════════════════════════════════════════════════════

/**
 * LOCOMO-MC10 多选题答题 + 精确匹配打分。
 *
 * 调用约定：runner 把 sample.id 作为 query 字符串传给 answer()——
 * judge 拿这个 id 去 sampleLookup 里取 question / choices，构造 MC prompt。
 *
 * expected 字段存的是 correctChoiceIndex 的字符串形式（"0"..."9"），
 * score 就是简单的索引匹配。
 */
export class LocomoMC10Judge implements TaskJudge {
  constructor(
    private readonly chatModel: BaseChatModel,
    private readonly sampleLookup: Map<string, BenchmarkSample>,
    private readonly onUsage?: UsageSink,
  ) {}

  async answer(messages: NormalizedMessage[], querySampleId: string): Promise<string> {
    const sample = this.sampleLookup.get(querySampleId)
    if (sample === undefined) return ''
    const question = (sample.meta?.['question'] as string) ?? ''
    const choices = (sample.meta?.['choices'] as string[]) ?? []

    const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J']
    const choiceLines = choices.map((c, i) => `${letters[i] ?? '?'}) ${c}`).join('\n')

    const system = new SystemMessage(
      'You are answering a multiple choice question about a long conversation. ' +
        'Read the provided context carefully. Then answer with exactly ONE LETTER (A-J) ' +
        'corresponding to the correct choice. Do not explain, just output the letter.',
    )
    const prompt = `${question}\n\nChoices:\n${choiceLines}\n\nAnswer with just the letter:`
    const lcMessages: BaseMessage[] = [
      system,
      ...messages.map(toLC),
      new HumanMessage(prompt),
    ]

    const resp = await invokeWithTimeout(this.chatModel, lcMessages, { maxTokens: 5 } as Record<
      string,
      unknown
    >)
    const usage = extractUsage(resp)
    this.onUsage?.({ ...usage, phase: 'answer' })

    const text = extractText(resp).trim().toUpperCase()
    for (const ch of text) {
      if (ch >= 'A' && ch <= 'J') {
        return String(letters.indexOf(ch))
      }
    }
    return ''
  }

  score(answer: string, expected: string): number {
    return answer === expected ? 1 : 0
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Structured Fidelity: exact substring match
// ═══════════════════════════════════════════════════════════════════════════

/**
 * 结构化保真任务的判分器——问的是"精确的字段值/函数签名是什么"，
 * 所以判分就是判断 candidate 里**包含** expected。不需要 LLM。
 */
export class StructuredFidelityJudge implements TaskJudge {
  constructor(
    private readonly chatModel: BaseChatModel,
    private readonly onUsage?: UsageSink,
  ) {}

  async answer(messages: NormalizedMessage[], query: string): Promise<string> {
    const system = new SystemMessage(
      'You will be shown a conversation that contains a config file, code snippet, ' +
        'or similar structured data. Read it carefully and answer the question with the ' +
        'exact value or line, verbatim, as it appears in the original. Do not paraphrase. ' +
        'Output only the answer, no explanation.',
    )
    const lcMessages: BaseMessage[] = [
      system,
      ...messages.map(toLC),
      new HumanMessage(query),
    ]
    const resp = await invokeWithTimeout(this.chatModel, lcMessages, { maxTokens: 200 } as Record<
      string,
      unknown
    >)
    const usage = extractUsage(resp)
    this.onUsage?.({ ...usage, phase: 'answer' })
    return extractText(resp).trim()
  }

  score(answer: string, expected: string): number {
    const a = answer.trim()
    const e = expected.trim()
    if (a.length === 0) return 0
    // 精确包含——答案里只要包含期望的子串就算对
    if (a.includes(e) || e.includes(a)) return 1
    return 0
  }
}
