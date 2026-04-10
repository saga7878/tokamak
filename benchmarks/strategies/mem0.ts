import { Memory, type MemoryConfig } from 'mem0ai/oss'
import type { BaseChatModel } from '@langchain/core/language_models/chat_models'
import type { NormalizedMessage } from '../../src/types/message.js'
import type { ContextStrategy, PrepareContext } from '../harness/types.js'
import { estimateTokens } from './shared.js'

export interface Mem0StrategyOptions {
  memory: Memory
  /** 限制每次 search 返回多少条 memory */
  searchLimit?: number
  name?: string
  /**
   * 已经 add() 过的 sampleKey 集合——跨 task 复用同一组 conversation 的 Mem0 记忆，
   * 避免重复的 fact extraction 成本（LOCOMO Task 1a 和 Task 1b 共享同样的 10 段对话）。
   */
  ingestedSampleIds?: Set<string>
}

/**
 * Mem0 作为 ContextStrategy 的包装。
 *
 * 工作流程（和 noop/tokamak 完全不同）：
 *   1. 用 sessionKey 作 userId，把整段会话 add() 进 Mem0
 *      （Mem0 内部走 LangChain chat model 做 fact extraction + dedupe）
 *   2. 用 query 做 search()，取 top K 相关 memory
 *   3. 把这些 memory 拼成一条 system message 返回
 *
 * 关键架构点：Mem0 用 provider:'langchain' 接入我们的共享 ChatOpenAI，
 * 所以它内部的所有 LLM 调用都会被 LangChainProviderAdapter.onUsage 回调抓到——
 * **Mem0 和其他策略的 token 成本对比 100% 可比**。
 */
export class Mem0Strategy implements ContextStrategy {
  readonly name: string
  private readonly memory: Memory
  private readonly searchLimit: number
  private readonly ingestedSampleIds: Set<string>
  /** runId 前缀，保证不同 benchmark 跑次互不污染 Chroma */
  private readonly runId: string

  constructor(opts: Mem0StrategyOptions) {
    this.name = opts.name ?? 'mem0'
    this.memory = opts.memory
    this.searchLimit = opts.searchLimit ?? 10
    this.ingestedSampleIds = opts.ingestedSampleIds ?? new Set()
    this.runId = `bench-${Date.now().toString(36)}`
  }

  async prepare(
    messages: NormalizedMessage[],
    context?: PrepareContext,
  ): Promise<{
    messages: NormalizedMessage[]
    tokensBefore: number
    tokensAfter: number
  }> {
    const tokensBefore = estimateTokens(messages)
    const query = context?.query
    const sessionKey = context?.sessionKey ?? 'anonymous'
    const userId = `${this.runId}-${sessionKey}`

    if (!query) {
      // 没有 query 就退化成 noop——Mem0 本质是 query-based retrieval
      return { messages, tokensBefore, tokensAfter: tokensBefore }
    }

    // ── Step 1: ingest（每个 sessionKey 只 add 一次） ─────────
    if (!this.ingestedSampleIds.has(sessionKey)) {
      const mem0Messages = messages.map((m) => ({
        role: m.role === 'system' ? 'user' : (m.role as 'user' | 'assistant'),
        content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? ''),
      }))
      try {
        await this.memory.add(mem0Messages, { userId })
        this.ingestedSampleIds.add(sessionKey)
      } catch (err) {
        console.error(
          `  ⚠️  Mem0.add() failed for ${sessionKey}:`,
          err instanceof Error ? err.message : err,
        )
        return { messages, tokensBefore, tokensAfter: tokensBefore }
      }
    }

    // ── Step 2: search ───────────────────────────────────────
    let memories: Array<{ memory: string; score?: number }> = []
    try {
      const searchResult = await this.memory.search(query, {
        userId,
        limit: this.searchLimit,
      } as Parameters<Memory['search']>[1])
      const results =
        (searchResult as { results?: Array<{ memory?: string; score?: number }> }).results ?? []
      memories = results
        .filter((r): r is { memory: string; score?: number } => typeof r.memory === 'string')
        .map((r) => ({
          memory: r.memory,
          ...(typeof r.score === 'number' ? { score: r.score } : {}),
        }))
    } catch (err) {
      console.error(
        `  ⚠️  Mem0.search() failed for ${sessionKey}:`,
        err instanceof Error ? err.message : err,
      )
      return { messages, tokensBefore, tokensAfter: tokensBefore }
    }

    // ── Step 3: 拼 system message 返回 ─────────────────────────
    const memoryText =
      memories.length === 0
        ? '(no relevant memories found)'
        : memories.map((m, i) => `${i + 1}. ${m.memory}`).join('\n')

    const preparedMessages: NormalizedMessage[] = [
      {
        uuid: `mem0-${sessionKey}`,
        role: 'system',
        content: `Relevant memories retrieved from long-term memory layer:\n${memoryText}`,
        timestamp: new Date(),
      },
    ]

    return {
      messages: preparedMessages,
      tokensBefore,
      tokensAfter: estimateTokens(preparedMessages),
    }
  }
}

// ── Factory ────────────────────────────────────────────────────────────────

export interface Mem0ConfigOptions {
  /**
   * LangChain ChatModel 实例——Mem0 会把所有内部 LLM 调用
   * （fact extraction、memory dedupe、search scoring）都走这个实例。
   * 这样所有策略使用同一个 LLM 后端，对比完全公平。
   */
  chatModel: BaseChatModel
  embedder: {
    apiKey: string
    model: string
    dimensions?: number
    baseURL?: string
  }
  /**
   * 向量库 collection 名字——in-memory 模式下用于隔离不同的 benchmark run。
   * 默认 'mem0_bench'。
   */
  collectionName?: string
}

/**
 * 创建一个使用 LangChain chat model + OpenAI embedder + 内存向量库的 Mem0 实例。
 *
 * 选 in-memory（`provider: 'memory'`）的原因：
 *   1. Mem0 OSS Node SDK 当前**不支持 Chroma**（只支持 memory/qdrant/redis/pgvector 等）
 *   2. benchmark 是 ephemeral 的，每次跑完不需要持久化
 *   3. 零外部依赖、零 docker、跑得更快
 */
export function createMem0Instance(opts: Mem0ConfigOptions): Memory {
  const dimensions = opts.embedder.dimensions ?? 3072
  const config: Partial<MemoryConfig> = {
    llm: {
      provider: 'langchain',
      config: {
        // Mem0 LangchainLLM 只要求 config.model 是 LangChain chat model 实例
        model: opts.chatModel,
      },
    },
    embedder: {
      provider: 'openai',
      config: {
        apiKey: opts.embedder.apiKey,
        model: opts.embedder.model,
        ...(opts.embedder.baseURL ? { openaiBaseUrl: opts.embedder.baseURL } : {}),
      },
    },
    vectorStore: {
      provider: 'memory',
      config: {
        collectionName: opts.collectionName ?? 'mem0_bench',
        dimension: dimensions,
      } as MemoryConfig['vectorStore']['config'],
    },
  }
  return new Memory(config)
}
