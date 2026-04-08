import type { NormalizedMessage } from '../types/message.js'
import type { CacheScope } from '../types/cache.js'
import type { BaseLLMAdapter } from '../types/adapter.js'
import { SYSTEM_PROMPT_DYNAMIC_BOUNDARY } from '../types/cache.js'
import { StabilityAnalyzer } from './stability-analyzer.js'

/**
 * 三层 Prompt Cache 分区管理器。
 *
 * 分区定义（来自 Claude Code splitSysPromptPrefix / buildSystemPromptBlocks）：
 *   global  — 系统提示中 SYSTEM_PROMPT_DYNAMIC_BOUNDARY 之前的静态内容
 *   org     — 工具 Schema、配置等组织级稳定内容
 *   session — 消息历史中的最后 2 条用户/助手消息（cache_control: ephemeral）
 *
 * 新增优化：StabilityAnalyzer 动态评分，支持内容从 session → org → global 的自动晋升。
 */
export class CachePartitionManager {
  private stabilityAnalyzer = new StabilityAnalyzer()

  // 缓存层晋升阈值（stable rounds 数量）
  private static readonly SESSION_TO_ORG_THRESHOLD = 5
  private static readonly ORG_TO_GLOBAL_THRESHOLD = 50

  /**
   * 根据内容稳定性评分决定应放在哪个缓存层。
   * @param key     内容标识符
   * @param content 当前内容
   */
  determineScope(key: string, content: string): CacheScope {
    const score = this.stabilityAnalyzer.observe(key, content)
    const history = this.stabilityAnalyzer.getHistory(key)

    if (!history) return 'session'

    // 晋升判断
    if (
      history.stableRoundsCount >= CachePartitionManager.ORG_TO_GLOBAL_THRESHOLD ||
      score > 0.95
    ) {
      return 'global'
    }
    if (
      history.stableRoundsCount >= CachePartitionManager.SESSION_TO_ORG_THRESHOLD ||
      score > 0.7
    ) {
      return 'org'
    }
    return 'session'
  }

  /**
   * 将系统提示按 SYSTEM_PROMPT_DYNAMIC_BOUNDARY 分割为静态/动态两部分，
   * 分别分配 global/session 缓存 scope。
   *
   * 对应 Claude Code splitSysPromptPrefix() 的简化版（三种完整模式）：
   *   模式 1：有 boundary → 静态部分用 global，动态部分用 session
   *   模式 2：无 boundary → 整体用 org
   */
  splitSystemPrompt(systemPrompt: string): Array<{ text: string; scope: CacheScope | null }> {
    const boundaryIndex = systemPrompt.indexOf(SYSTEM_PROMPT_DYNAMIC_BOUNDARY)

    if (boundaryIndex === -1) {
      // 无 boundary，整体视为 org 级别
      return [{ text: systemPrompt, scope: 'org' }]
    }

    const staticPart = systemPrompt.slice(0, boundaryIndex)
    const dynamicPart = systemPrompt.slice(
      boundaryIndex + SYSTEM_PROMPT_DYNAMIC_BOUNDARY.length,
    )

    const parts: Array<{ text: string; scope: CacheScope | null }> = []
    if (staticPart) parts.push({ text: staticPart, scope: 'global' })
    if (dynamicPart) parts.push({ text: dynamicPart, scope: 'session' })
    return parts
  }

  /**
   * 向消息列表注入 session cache 断点（cache_control: ephemeral）。
   *
   * 严格对应 Claude Code addCacheBreakpoints()：
   *   只给最后 2 个用户/助手消息的最后一个 content block 打标记。
   *   过多标记会浪费 cache_creation token（每个断点都触发缓存写入）。
   *
   * 不支持 prompt caching 的适配器直接返回原始消息。
   */
  addSessionCacheBreakpoints(
    messages: NormalizedMessage[],
    adapter: BaseLLMAdapter,
  ): NormalizedMessage[] {
    if (!adapter.supportsPromptCaching()) return messages

    let marked = 0
    const result = [...messages]

    // 从后往前找最多 2 个用户/助手消息，打 cacheControl 标记
    for (let i = result.length - 1; i >= 0 && marked < 2; i--) {
      const msg = result[i]!
      if (msg.role === 'user' || msg.role === 'assistant') {
        result[i] = { ...msg, cacheControl: { type: 'ephemeral' } }
        marked++
      }
    }

    return result
  }

  /** 重置会话结束时的稳定性历史 */
  resetSession(): void {
    // StabilityAnalyzer 的历史是跨会话的，此处按需清理特定 key
    // 通常工具 schema 等 org-level 内容的历史应保留
  }
}
