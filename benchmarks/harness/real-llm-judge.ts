import type Anthropic from '@anthropic-ai/sdk'
import type { NormalizedMessage } from '../../src/types/message.js'
import type { TaskJudge } from './types.js'

/**
 * 用真实 Claude 作为 judge 的 NIAH 打分器。
 *
 * 仅在 ANTHROPIC_API_KEY 存在时启用；否则 run.ts 会回退到 OracleJudge。
 * 判分方式：把处理后的上下文 + 问题发给 Claude，要求只输出 `NEEDLE:xxx`，
 * 然后用正则在答案里搜 needle。这样既利用了真实 LLM 的理解能力，
 * 又避开了"LLM-as-judge 打软分"的不确定性。
 */
export class RealClaudeJudge implements TaskJudge {
  constructor(
    private readonly client: Anthropic,
    private readonly model: string = 'claude-haiku-4-5',
  ) {}

  async answer(messages: NormalizedMessage[], query: string): Promise<string> {
    // 把 NormalizedMessage 投影成 Anthropic messages API 的最小 shape。
    // 只保留 user/assistant（system 合并到 system 参数），content 强制成 string。
    const systemChunks: string[] = []
    const apiMessages: Array<{ role: 'user' | 'assistant'; content: string }> = []
    for (const m of messages) {
      const text =
        typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')
      if (m.role === 'system') {
        systemChunks.push(text)
      } else {
        apiMessages.push({ role: m.role, content: text })
      }
    }
    // Claude API 要求第一条必须是 user——如果消息流以 assistant 开头，前面补一条占位 user。
    if (apiMessages.length === 0 || apiMessages[0]?.role !== 'user') {
      apiMessages.unshift({ role: 'user', content: '(context below)' })
    }
    apiMessages.push({
      role: 'user',
      content: `${query}\n\nRespond with ONLY the needle string in the form NEEDLE:xxx, nothing else.`,
    })

    const systemText = systemChunks.join('\n\n')
    const response = await this.client.messages.create({
      model: this.model,
      max_tokens: 64,
      messages: apiMessages,
      ...(systemText ? { system: systemText } : {}),
    })

    const textBlock = response.content.find((b) => b.type === 'text')
    return textBlock && 'text' in textBlock ? textBlock.text : ''
  }

  score(answer: string, expected: string): number {
    const match = answer.match(/NEEDLE:([A-Za-z0-9-]+)/)
    if (!match || !match[1]) return 0
    return match[1] === expected ? 1 : 0
  }
}
