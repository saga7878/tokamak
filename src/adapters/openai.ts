import type OpenAI from 'openai'
import type { NormalizedMessage, ContentBlock, ToolUseBlock, ToolResultBlock } from '../types/message.js'
import type { ModelContextConfig } from '../types/context.js'
import type { CacheScope } from '../types/cache.js'
import type { GenerateSummaryOptions, TokenCountResult } from '../types/adapter.js'
import { BaseLLMAdapter } from '../types/adapter.js'
import { openaiCompactPromptStrategy } from '../compaction/full/prompt-strategy-openai.js'

const MAX_COMPACT_OUTPUT_TOKENS = 20_000

const OPENAI_MODEL_CONFIGS: Record<string, Partial<ModelContextConfig>> = {
  'gpt-4o':          { contextWindowSize: 128_000, maxOutputTokens: 16_384 },
  'gpt-4o-mini':     { contextWindowSize: 128_000, maxOutputTokens: 16_384 },
  'gpt-4-turbo':     { contextWindowSize: 128_000, maxOutputTokens: 4_096 },
  'o3':              { contextWindowSize: 200_000, maxOutputTokens: 100_000 },
  'o3-mini':         { contextWindowSize: 200_000, maxOutputTokens: 65_536 },
  'o1':              { contextWindowSize: 200_000, maxOutputTokens: 100_000 },
  'o1-mini':         { contextWindowSize: 128_000, maxOutputTokens: 65_536 },
  // DeepSeek 系列——通过 baseURL=https://api.deepseek.com/v1 走 OpenAI 兼容协议
  'deepseek-chat':     { contextWindowSize: 64_000,  maxOutputTokens: 8_192 },
  'deepseek-reasoner': { contextWindowSize: 64_000,  maxOutputTokens: 8_192 },
}

export type OpenAIAdapterOptions = {
  client: OpenAI
  model: string
}

export class OpenAIAdapter extends BaseLLMAdapter {
  private client: OpenAI
  private model: string

  constructor(options: OpenAIAdapterOptions) {
    super()
    this.client = options.client
    this.model = options.model
  }

  supportsPromptCaching(): boolean {
    // OpenAI 没有显式 cache_control API（部分模型有自动 prefix caching，但无法手动控制）
    return false
  }

  supportsCacheEditing(): boolean {
    return false
  }

  override get compactPromptStrategy() {
    return openaiCompactPromptStrategy
  }

  /**
   * 模型感知策略解析：只对 OPENAI_MODEL_CONFIGS 中列出的已知 OpenAI / 兼容模型
   * 返回 `openaiCompactPromptStrategy`；对未知模型（如通过 baseURL 转接的 Claude、
   * Gemini 等）返回 `undefined`，使解析链回退到 `claudeCompactPromptStrategy`。
   *
   * 这样避免在 per-call model override 指向非 OpenAI 后端时悄悄发送错误 prompt。
   */
  override compactPromptStrategyFor(model?: string): import('../types/compaction.js').CompactPromptStrategy | undefined {
    const effective = model ?? this.model
    const isKnownOpenAI = Object.keys(OPENAI_MODEL_CONFIGS).some(k => effective.includes(k))
    return isKnownOpenAI ? openaiCompactPromptStrategy : undefined
  }

  getModelConfig(model: string): ModelContextConfig {
    const key = Object.keys(OPENAI_MODEL_CONFIGS).find(k => model.includes(k)) ?? model
    const override = OPENAI_MODEL_CONFIGS[key] ?? {}
    return {
      contextWindowSize: override.contextWindowSize ?? 128_000,
      maxOutputTokens: override.maxOutputTokens ?? 4_096,
      maxCompactOutputTokens: MAX_COMPACT_OUTPUT_TOKENS,
    }
  }

  normalizeMessage(raw: unknown): NormalizedMessage {
    const msg = raw as { role: string; content: unknown }
    const normalized: NormalizedMessage = {
      uuid: crypto.randomUUID(),
      role: msg.role as NormalizedMessage['role'],
      content: this.normalizeContent(msg.content),
      timestamp: new Date(),
    }
    return normalized
  }

  denormalizeMessages(messages: NormalizedMessage[]): unknown[] {
    return messages.map(msg => ({
      role: msg.role === 'system' ? 'system' : msg.role,
      content: this.denormalizeContent(msg),
    }))
  }

  async countTokens(
    _messages: NormalizedMessage[],
    _tools?: unknown[],
  ): Promise<TokenCountResult | null> {
    // OpenAI 没有专门的 token 计数 API，回退到本地估算
    return null
  }

  async generateCompactSummary(
    messages: NormalizedMessage[],
    prompt: string,
    options: GenerateSummaryOptions,
  ): Promise<string> {
    const model = options.model ?? this.model
    // 夹紧到模型实际能生成的 token 数——OpenAI-兼容服务（DeepSeek、Moonshot 等）
    // 的 max_tokens 上限远低于 OpenAI 本体，硬传 20k 会被服务端 400。
    const modelCap = this.getModelConfig(model).maxOutputTokens
    const maxTokens = Math.min(options.maxOutputTokens, modelCap)
    const response = await this.client.chat.completions.create({
      model,
      max_tokens: maxTokens,
      messages: [
        ...this.denormalizeMessages(messages),
        { role: 'user', content: prompt },
      ] as Parameters<typeof this.client.chat.completions.create>[0]['messages'],
    })

    const text = response.choices[0]?.message?.content
    if (!text) throw new Error('Compact summary: OpenAI returned no text output')
    return text
  }

  /** OpenAI 无 cache_control，直接返回原始消息 */
  injectCacheBreakpoints(
    messages: NormalizedMessage[],
    _scope: CacheScope,
  ): NormalizedMessage[] {
    return messages
  }

  // ── 内部辅助 ─────────────────────────────────────────────────────────────

  private normalizeContent(content: unknown): NormalizedMessage['content'] {
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return String(content)

    return content.map((block: unknown): ContentBlock => {
      const b = block as Record<string, unknown>
      if (b['type'] === 'text') {
        return { type: 'text', text: String(b['text'] ?? '') }
      }
      if (b['type'] === 'tool_use' || b['type'] === 'function') {
        return {
          type: 'tool_use',
          id: String(b['id'] ?? crypto.randomUUID()),
          name: String(b['name'] ?? b['function']),
          input: (b['input'] ?? b['arguments'] ?? {}) as Record<string, unknown>,
        }
      }
      if (b['type'] === 'tool_result') {
        return {
          type: 'tool_result',
          tool_use_id: String(b['tool_use_id'] ?? b['tool_call_id'] ?? ''),
          content: String(b['content'] ?? ''),
        }
      }
      return { type: 'text', text: JSON.stringify(block) }
    })
  }

  private denormalizeContent(msg: NormalizedMessage): unknown {
    if (typeof msg.content === 'string') return msg.content
    return (msg.content as ContentBlock[]).map((block): unknown => {
      if (block.type === 'tool_use') {
        const b = block as ToolUseBlock
        return {
          type: 'function',
          function: { name: b.name, arguments: JSON.stringify(b.input) },
        }
      }
      if (block.type === 'tool_result') {
        const b = block as ToolResultBlock
        return { role: 'tool', tool_call_id: b.tool_use_id, content: String(b.content) }
      }
      return block
    })
  }
}
