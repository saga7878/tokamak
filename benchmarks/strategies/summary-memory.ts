import type { BaseLLMAdapter } from '../../src/types/adapter.js'
import type { NormalizedMessage } from '../../src/types/message.js'
import type { ContextStrategy } from '../harness/types.js'
import { estimateTokens } from './shared.js'

export interface SummaryMemoryOptions {
  /** 触发摘要的 token 阈值；超过就把"最后 keepLastN 条之前的所有消息"做一次全量摘要 */
  maxTokens: number
  /** 缓冲区尾部保留的原文消息数 */
  keepLastN: number
}

/**
 * LangChain ConversationSummaryBufferMemory 的等价实现（不依赖 LangChain）。
 *
 * 算法（和 LangChain python 源码一致）：
 *   1. 估算 messages 的总 token
 *   2. 若 ≤ maxTokens，原样返回
 *   3. 否则把 messages 切成 [old..., last K]
 *   4. 对 old 调 adapter.generateCompactSummary 生成摘要
 *   5. 返回 [summary_as_system_msg, ...last K]
 *
 * 这是开源领域最常见的上下文压缩 baseline；用它和 Tokamak 对比，可以直接回答
 * "Tokamak 相对 LangChain 的 SummaryBufferMemory 提升了多少"这个问题。
 */
export class SummaryMemoryStrategy implements ContextStrategy {
  readonly name: string

  constructor(
    private readonly adapter: BaseLLMAdapter,
    private readonly options: SummaryMemoryOptions,
    name = 'summary-memory (LangChain-equiv)',
  ) {
    this.name = name
  }

  async prepare(messages: NormalizedMessage[]) {
    const tokensBefore = estimateTokens(messages)
    if (tokensBefore <= this.options.maxTokens || messages.length <= this.options.keepLastN) {
      return { messages, tokensBefore, tokensAfter: tokensBefore }
    }

    const cutIdx = messages.length - this.options.keepLastN
    const oldMessages = messages.slice(0, cutIdx)
    const tail = messages.slice(cutIdx)

    const summaryText = await this.adapter.generateCompactSummary(
      oldMessages,
      'Summarize the prior conversation. Preserve all key identifiers, numbers, and named entities verbatim.',
      { maxOutputTokens: 1_000 },
    )

    const summaryMessage: NormalizedMessage = {
      uuid: `summary-${Date.now()}`,
      role: 'system',
      content: `Previous conversation summary:\n${summaryText}`,
      timestamp: new Date(),
    }

    const prepared = [summaryMessage, ...tail]
    return { messages: prepared, tokensBefore, tokensAfter: estimateTokens(prepared) }
  }
}
