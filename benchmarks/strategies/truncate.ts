import type { NormalizedMessage } from '../../src/types/message.js'
import type { ContextStrategy } from '../harness/types.js'
import { estimateTokens } from './shared.js'

/** 基线 1：保留最前 N 条 + 最后 M 条，中间全丢 */
export class TruncateStrategy implements ContextStrategy {
  readonly name: string
  constructor(
    private readonly keepHead: number,
    private readonly keepTail: number,
  ) {
    this.name = `truncate(head=${keepHead},tail=${keepTail})`
  }

  async prepare(messages: NormalizedMessage[]) {
    const tokensBefore = estimateTokens(messages)
    if (messages.length <= this.keepHead + this.keepTail) {
      return { messages, tokensBefore, tokensAfter: tokensBefore }
    }
    const head = messages.slice(0, this.keepHead)
    const tail = messages.slice(messages.length - this.keepTail)
    const kept = [...head, ...tail]
    return { messages: kept, tokensBefore, tokensAfter: estimateTokens(kept) }
  }
}
