import type { NormalizedMessage } from '../../src/types/message.js'
import { ContextWindowManager } from '../../src/middleware/context-manager.js'
import type { ContextStrategy, PrepareContext } from '../harness/types.js'
import { estimateTokens } from './shared.js'

/**
 * 被测策略：包一层 ContextWindowManager。
 *
 * 注意：ContextWindowManager 需要一个 adapter 来触发实际压缩。
 * 每个样本使用独立的 sessionKey 避免并发访问同一个 session state
 * （ContextWindowManager 的 session state 不是 thread-safe 的）。
 */
export class TokamakStrategy implements ContextStrategy {
  readonly name: string
  private counter = 0

  constructor(
    private readonly manager: ContextWindowManager,
    private readonly sessionKeyPrefix: string,
    name = 'tokamak',
  ) {
    this.name = name
  }

  async prepare(messages: NormalizedMessage[], context?: PrepareContext) {
    const tokensBefore = estimateTokens(messages)
    // 优先使用 runner 传入的 sessionKey（用于 multi-turn 同一个会话连续压缩）；
    // 否则给每个样本分配独立 sessionKey，确保并发安全
    const sessionKey =
      context?.sessionKey ?? `${this.sessionKeyPrefix}-${this.counter++}`
    const { messages: prepared } = await this.manager.prepareMessages(messages, {
      sessionKey,
    })
    return { messages: prepared, tokensBefore, tokensAfter: estimateTokens(prepared) }
  }
}
