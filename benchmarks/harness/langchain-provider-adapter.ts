import { BaseLLMAdapter } from '../../src/types/adapter.js'
import type { GenerateSummaryOptions, TokenCountResult } from '../../src/types/adapter.js'
import type { NormalizedMessage } from '../../src/types/message.js'
import type { ModelContextConfig } from '../../src/types/context.js'
import type { CacheScope } from '../../src/types/cache.js'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  type BaseMessage,
} from '@langchain/core/messages'

export interface LangChainProviderAdapterOptions {
  /** 任意 LangChain ChatModel——ChatOpenAI / ChatAnthropic / ChatGoogle 等都行 */
  chatModel: BaseChatModel
  /** 用于日志和 model 标识；不影响 LangChain 调用本身 */
  modelLabel: string
  /** Tokamak 的 ThresholdCalculator 用这个来算 effective window 和阈值 */
  modelConfig: ModelContextConfig
  /**
   * 累计 token 用量回调；每次调 generateCompactSummary 后会调用，
   * 让外部可以追踪真实成本。
   */
  onUsage?: (usage: { inputTokens: number; outputTokens: number; modelLabel: string }) => void
  /** 单次 LLM 请求超时（ms），默认 90000 */
  requestTimeoutMs?: number | undefined
}

/**
 * 用 LangChain 的 BaseChatModel 接口实现 Tokamak 的 BaseLLMAdapter。
 *
 * 这层抽象的意义：所有策略（Tokamak / Mem0 包装 / SummaryMemory / 朴素 baseline）
 * 都通过同一个 LangChain ChatModel 实例与 LLM 交互，保证对比时**底层 LLM 完全一致**。
 *
 * 切换 provider 只需在 run.ts 里换一行：
 *   new ChatOpenAI({ ... }) → new ChatAnthropic({ ... })
 * 其余代码零改动。
 */
export class LangChainProviderAdapter extends BaseLLMAdapter {
  constructor(private readonly opts: LangChainProviderAdapterOptions) {
    super()
  }

  // ── 消息格式转换 ─────────────────────────────────────────

  normalizeMessage(raw: unknown): NormalizedMessage {
    // 假设 raw 是 LangChain BaseMessage——把它转成 Tokamak 的 NormalizedMessage
    const msg = raw as BaseMessage
    const t = msg.getType()
    const role: NormalizedMessage['role'] =
      t === 'human' ? 'user' : t === 'system' ? 'system' : 'assistant'
    const content = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content)
    return {
      uuid: crypto.randomUUID(),
      role,
      content,
      timestamp: new Date(),
    }
  }

  denormalizeMessages(messages: NormalizedMessage[]): unknown[] {
    return messages.map((m) => this.toLangChainMessage(m))
  }

  private toLangChainMessage(m: NormalizedMessage): BaseMessage {
    const text = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')
    if (m.role === 'system') return new SystemMessage(text)
    if (m.role === 'assistant') return new AIMessage(text)
    return new HumanMessage(text)
  }

  // ── 模型能力 ─────────────────────────────────────────────

  getModelConfig(_model: string): ModelContextConfig {
    return this.opts.modelConfig
  }

  supportsPromptCaching(): boolean {
    // LangChain 抽象层下大部分 provider 不暴露 cache_control，留给 OverrideAdapter / 真实 adapter 处理
    return false
  }

  supportsCacheEditing(): boolean {
    return false
  }

  // ── Token 计数 ────────────────────────────────────────────

  async countTokens(
    _messages: NormalizedMessage[],
    _tools?: unknown[],
  ): Promise<TokenCountResult | null> {
    // 让 Tokamak 的内置 estimator 兜底——LangChain 的 token 计数 API 在不同 provider 下不一致
    return null
  }

  // ── 摘要生成 ─────────────────────────────────────────────

  async generateCompactSummary(
    messages: NormalizedMessage[],
    prompt: string,
    options: GenerateSummaryOptions,
  ): Promise<string> {
    const lcMessages: BaseMessage[] = [
      ...messages.map((m) => this.toLangChainMessage(m)),
      new HumanMessage(prompt),
    ]

    // 夹紧到 modelConfig 上限——避免 DeepSeek 等服务端 max_tokens 上限被突破
    const cap = this.opts.modelConfig.maxOutputTokens
    const maxTokens = Math.min(options.maxOutputTokens, cap)

    // BaseChatModel.CallOptions 不强类型 max_tokens，不同 provider 字段名不同
    // OpenAI 系列接 `max_tokens`，Anthropic 接 `maxTokens`，全都塞进去由 provider 自己挑
    const callOptions = { maxTokens, max_tokens: maxTokens } as Record<string, unknown>
    const timeoutMs = (this.opts.requestTimeoutMs ?? 90_000)
    let timer: NodeJS.Timeout | undefined
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`LLM request timed out after ${timeoutMs}ms`)),
        timeoutMs,
      )
    })
    let response: Awaited<ReturnType<BaseChatModel['invoke']>>
    try {
      response = await Promise.race([
        this.opts.chatModel.invoke(lcMessages, callOptions),
        timeoutPromise,
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }

    // 累计用量到外部回调
    const usage = response.usage_metadata
    if (usage && this.opts.onUsage) {
      this.opts.onUsage({
        inputTokens: usage.input_tokens ?? 0,
        outputTokens: usage.output_tokens ?? 0,
        modelLabel: this.opts.modelLabel,
      })
    }

    // 提取纯文本
    const content = response.content
    if (typeof content === 'string') return content
    if (Array.isArray(content)) {
      return content
        .map((block) => {
          if (typeof block === 'string') return block
          if (block && typeof block === 'object' && 'text' in block) {
            return String((block as { text: unknown }).text)
          }
          return ''
        })
        .join('')
    }
    return ''
  }

  // ── 缓存断点（无操作） ────────────────────────────────────

  injectCacheBreakpoints(
    messages: NormalizedMessage[],
    _scope: CacheScope,
  ): NormalizedMessage[] {
    return messages
  }
}
