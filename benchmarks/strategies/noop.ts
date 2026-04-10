import type { NormalizedMessage } from '../../src/types/message.js'
import type { ContextStrategy } from '../harness/types.js'
import { estimateTokens } from './shared.js'

/** 基线 0：什么都不做，原样返回 */
export class NoopStrategy implements ContextStrategy {
  readonly name = 'noop'
  async prepare(messages: NormalizedMessage[]) {
    const t = estimateTokens(messages)
    return { messages, tokensBefore: t, tokensAfter: t }
  }
}
