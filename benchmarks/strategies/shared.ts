import type { NormalizedMessage } from '../../src/types/message.js'

/**
 * 所有策略共用的 token 估算器，使用 chars/4 的确定性公式。
 *
 * 故意不走适配器的真实 token 计数——因为不同策略可能基于不同模型，
 * 用同一把尺量出来的相对差值才是公平比较。
 */
export function estimateTokens(messages: NormalizedMessage[]): number {
  let chars = 0
  for (const m of messages) {
    chars += typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content ?? '').length
  }
  return Math.ceil(chars / 4)
}
