import type OpenAI from 'openai'
import type { NormalizedMessage } from '../../src/types/message.js'
import type { TaskJudge } from './types.js'

/**
 * OpenAI 兼容协议的真实 LLM judge——可以打 OpenAI、DeepSeek、Moonshot、
 * 任何声称"和 OpenAI API 兼容"的服务。
 *
 * 和 RealClaudeJudge 的区别仅在 SDK，打分逻辑一致：
 *   1. 把处理后的上下文 + 问题喂给模型
 *   2. 要求只输出 NEEDLE:xxx
 *   3. 用正则抽取、精确匹配
 */
export class OpenAILikeJudge implements TaskJudge {
  constructor(
    private readonly client: OpenAI,
    private readonly model: string,
    /** 服务名，只用于日志/报告——"deepseek"、"openai" 等 */
    readonly providerLabel: string = 'openai-like',
  ) {}

  async answer(messages: NormalizedMessage[], query: string): Promise<string> {
    const apiMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = []
    for (const m of messages) {
      const text =
        typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')
      apiMessages.push({ role: m.role, content: text })
    }
    apiMessages.push({
      role: 'user',
      content: `${query}\n\nRespond with ONLY the needle string in the form NEEDLE:xxx, nothing else.`,
    })

    const response = await this.client.chat.completions.create({
      model: this.model,
      max_tokens: 64,
      messages: apiMessages,
    })

    return response.choices[0]?.message?.content ?? ''
  }

  score(answer: string, expected: string): number {
    const match = answer.match(/NEEDLE:([A-Za-z0-9-]+)/)
    if (!match || !match[1]) return 0
    return match[1] === expected ? 1 : 0
  }
}
