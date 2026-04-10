import type { NormalizedMessage } from '../../src/types/message.js'
import type { TaskJudge } from './types.js'

/**
 * 确定性 Oracle 打分器——不调用任何 LLM。
 *
 * 它会在策略已经处理完的 messages 里直接搜索 `NEEDLE:xxx` 标记。
 * 如果策略把 needle 所在的消息截掉或压缩掉了，分数自然是 0——
 * 这恰恰是 needle-in-a-haystack 任务想衡量的东西。
 *
 * Phase 4 会替换成真实 LLM judge。
 */
export class OracleJudge implements TaskJudge {
  async answer(messages: NormalizedMessage[], _query: string): Promise<string> {
    for (const m of messages) {
      const text =
        typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')
      const match = text.match(/NEEDLE:([A-Za-z0-9-]+)/)
      if (match && match[1]) return match[1]
    }
    return ''
  }

  score(answer: string, expected: string): number {
    return answer.trim() === expected.trim() ? 1 : 0
  }
}
