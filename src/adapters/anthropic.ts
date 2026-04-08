import type Anthropic from '@anthropic-ai/sdk'
import type { NormalizedMessage, ContentBlock } from '../types/message.js'
import type { ModelContextConfig } from '../types/context.js'
import type { CacheScope } from '../types/cache.js'
import type { GenerateSummaryOptions, TokenCountResult } from '../types/adapter.js'
import { BaseLLMAdapter } from '../types/adapter.js'

/** 来自 Claude Code context.ts 的精确常量 */
const MODEL_CONTEXT_WINDOW_DEFAULT = 200_000
const MAX_OUTPUT_TOKENS_DEFAULT = 32_000
const MAX_COMPACT_OUTPUT_TOKENS = 20_000

const ANTHROPIC_MODEL_CONFIGS: Record<string, Partial<ModelContextConfig>> = {
  'claude-opus-4-6':          { contextWindowSize: 200_000, maxOutputTokens: 32_000 },
  'claude-sonnet-4-6':        { contextWindowSize: 200_000, maxOutputTokens: 128_000 },
  'claude-haiku-4-5':         { contextWindowSize: 200_000, maxOutputTokens: 8_096 },
  'claude-opus-4-5':          { contextWindowSize: 200_000, maxOutputTokens: 32_000 },
  'claude-sonnet-4-5':        { contextWindowSize: 200_000, maxOutputTokens: 8_096 },
  'claude-3-7-sonnet-latest': { contextWindowSize: 200_000, maxOutputTokens: 128_000 },
  'claude-3-5-sonnet-latest': { contextWindowSize: 200_000, maxOutputTokens: 8_096 },
  'claude-3-5-haiku-latest':  { contextWindowSize: 200_000, maxOutputTokens: 8_096 },
  'claude-3-opus-latest':     { contextWindowSize: 200_000, maxOutputTokens: 4_096 },
}

export type AnthropicAdapterOptions = {
  client: Anthropic
  model: string
  /** 默认 false。启用后自动注入 cache_control（需要 API 支持） */
  enablePromptCaching?: boolean
  /** 支持 1h TTL 缓存（Anthropic beta 功能） */
  enable1hCacheTTL?: boolean
}

export class AnthropicAdapter extends BaseLLMAdapter {
  private client: Anthropic
  private model: string
  private _enablePromptCaching: boolean
  private _enable1hCacheTTL: boolean

  constructor(options: AnthropicAdapterOptions) {
    super()
    this.client = options.client
    this.model = options.model
    this._enablePromptCaching = options.enablePromptCaching ?? true
    this._enable1hCacheTTL = options.enable1hCacheTTL ?? false
  }

  supportsPromptCaching(): boolean {
    return this._enablePromptCaching
  }

  supportsCacheEditing(): boolean {
    return false // cache_edits 是 Anthropic 内部功能，暂不暴露
  }

  getModelConfig(model: string): ModelContextConfig {
    const key = Object.keys(ANTHROPIC_MODEL_CONFIGS).find(k => model.includes(k)) ?? model
    const override = ANTHROPIC_MODEL_CONFIGS[key] ?? {}
    return {
      contextWindowSize: override.contextWindowSize ?? MODEL_CONTEXT_WINDOW_DEFAULT,
      maxOutputTokens: override.maxOutputTokens ?? MAX_OUTPUT_TOKENS_DEFAULT,
      maxCompactOutputTokens: MAX_COMPACT_OUTPUT_TOKENS,
    }
  }

  normalizeMessage(raw: unknown): NormalizedMessage {
    const msg = raw as { role: string; content: unknown; id?: string }
    const normalized: NormalizedMessage = {
      uuid: crypto.randomUUID(),
      role: msg.role as NormalizedMessage['role'],
      content: msg.content as NormalizedMessage['content'],
      timestamp: new Date(),
    }
    if (msg.id !== undefined) normalized.messageId = msg.id
    return normalized
  }

  denormalizeMessages(messages: NormalizedMessage[]): unknown[] {
    return messages.map(msg => ({
      role: msg.role,
      content: this.denormalizeContent(msg),
      ...(msg.cacheControl ? { cache_control: msg.cacheControl } : {}),
    }))
  }

  async countTokens(
    messages: NormalizedMessage[],
    tools?: unknown[],
  ): Promise<TokenCountResult | null> {
    try {
      const response = await this.client.beta.messages.countTokens({
        model: this.model,
        messages: this.denormalizeMessages(messages) as Parameters<
          typeof this.client.beta.messages.countTokens
        >[0]['messages'],
        ...(tools && tools.length > 0 ? { tools: tools as never } : {}),
        betas: ['prompt-caching-2024-07-31'],
      })
      return { tokens: response.input_tokens, isExact: true }
    } catch {
      return null
    }
  }

  async generateCompactSummary(
    messages: NormalizedMessage[],
    prompt: string,
    options: GenerateSummaryOptions,
  ): Promise<string> {
    const model = options.model ?? this.model
    const response = await this.client.messages.create({
      model,
      max_tokens: options.maxOutputTokens,
      messages: [
        ...this.denormalizeMessages(messages),
        { role: 'user', content: prompt },
      ] as Parameters<typeof this.client.messages.create>[0]['messages'],
    })

    const textBlock = response.content.find(b => b.type === 'text')
    if (!textBlock || textBlock.type !== 'text') {
      throw new Error('Compact summary: LLM returned no text output')
    }
    return textBlock.text
  }

  injectCacheBreakpoints(
    messages: NormalizedMessage[],
    _scope: CacheScope,
  ): NormalizedMessage[] {
    if (!this._enablePromptCaching) return messages

    // session scope：给最后 2 个用户/助手消息打 cache_control: ephemeral
    let marked = 0
    const result = [...messages]
    for (let i = result.length - 1; i >= 0 && marked < 2; i--) {
      const msg = result[i]!
      if (msg.role === 'user' || msg.role === 'assistant') {
        result[i] = {
          ...msg,
          cacheControl: {
            type: 'ephemeral',
            ...(this._enable1hCacheTTL ? { ttl: '1h' as const } : {}),
          },
        }
        marked++
      }
    }
    return result
  }

  // ── 内部辅助 ─────────────────────────────────────────────────────────────

  private denormalizeContent(msg: NormalizedMessage): unknown {
    if (typeof msg.content === 'string') return msg.content
    return (msg.content as ContentBlock[]).map(block => {
      if (block.type === 'tool_result') {
        return {
          type: 'tool_result',
          tool_use_id: block.tool_use_id,
          content: block.content,
          ...(block.is_error ? { is_error: true } : {}),
        }
      }
      return block
    })
  }
}
