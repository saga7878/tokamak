import type { CacheBreakDetectionState, CacheBreakEvent } from '../types/cache.js'
import { CACHE_BREAK_MIN_TOKEN_DROP, CACHE_BREAK_RELATIVE_THRESHOLD } from '../types/cache.js'
import { djb2Hash } from '../utils/hash.js'

/**
 * 缓存命中率下降检测器。
 *
 * 移植自 Claude Code promptCacheBreakDetection.ts（去掉 Anthropic 内部事件上报）。
 *
 * 工作流程：
 *   Phase 1（API 调用前）：recordPromptState() 记录 systemPrompt + tools 哈希
 *   Phase 2（API 响应后）：checkForBreak() 检测 cacheReadTokens 是否异常下降
 *
 * 双重阈值过滤误报（来自 Claude Code 源码注释）：
 *   - 绝对 token 下降 < CACHE_BREAK_MIN_TOKEN_DROP(2000) → 正常波动，不报
 *   - 相对下降 < CACHE_BREAK_RELATIVE_THRESHOLD(5%) → 正常波动，不报
 *
 * 主动操作导致的预期下降需预先通知：
 *   - microcompact 执行后调用 notifyCacheDeletion() → 下次 break 检测跳过
 *   - compaction 执行后调用 notifyCompaction() → 重置基线
 */
export class CacheBreakDetector {
  private states = new Map<string, CacheBreakDetectionState>()

  /**
   * Phase 1 — API 调用前记录当前 prompt 状态。
   * @param sessionKey  会话唯一标识
   * @param systemHash  系统提示内容哈希
   * @param toolsHash   工具 schema 哈希
   */
  recordPromptState(
    sessionKey: string,
    systemHash: number,
    toolsHash: number,
  ): void {
    const prev = this.states.get(sessionKey)
    this.states.set(sessionKey, {
      sessionKey,
      systemHash,
      toolsHash,
      prevCacheReadTokens: prev?.prevCacheReadTokens ?? null,
      cacheDeletionsPending: prev?.cacheDeletionsPending ?? false,
      compactionPending: prev?.compactionPending ?? false,
      callCount: (prev?.callCount ?? 0) + 1,
    })
  }

  /**
   * Phase 2 — API 响应后检测缓存命中率是否异常下降。
   * @returns CacheBreakEvent 表示检测到真实缓存破坏；null 表示正常
   */
  checkForBreak(
    sessionKey: string,
    cacheReadTokens: number,
    _cacheCreationTokens: number,
  ): CacheBreakEvent | null {
    const state = this.states.get(sessionKey)
    if (!state) return null

    // 更新 prevCacheReadTokens
    const prevTokens = state.prevCacheReadTokens
    state.prevCacheReadTokens = cacheReadTokens

    // 若是主动删除操作导致的预期下降，跳过报警并清除标记
    if (state.cacheDeletionsPending) {
      state.cacheDeletionsPending = false
      return null
    }

    // 若是压缩后基线重置，跳过报警并清除标记
    if (state.compactionPending) {
      state.compactionPending = false
      return null
    }

    // 首次调用或没有基线数据，跳过
    if (prevTokens === null || prevTokens === 0) return null

    const drop = prevTokens - cacheReadTokens

    // 过滤正常波动：绝对下降 < 2000 或相对下降 < 5%
    if (drop < CACHE_BREAK_MIN_TOKEN_DROP) return null
    if (drop / prevTokens < CACHE_BREAK_RELATIVE_THRESHOLD) return null

    return {
      sessionKey,
      tokenDrop: drop,
      relativeDrop: drop / prevTokens,
      callCount: state.callCount,
    }
  }

  /**
   * 通知检测器：即将执行 microcompact（主动删除工具结果内容）。
   * 下一次 API 响应的 cacheReadTokens 下降是预期行为，不应触发报警。
   */
  notifyCacheDeletion(sessionKey: string): void {
    const state = this.states.get(sessionKey)
    if (state) {
      state.cacheDeletionsPending = true
    }
  }

  /**
   * 通知检测器：即将执行 compaction（对话历史大幅重置）。
   * 压缩后基线应重置，避免误报。
   */
  notifyCompaction(sessionKey: string): void {
    const state = this.states.get(sessionKey)
    if (state) {
      state.compactionPending = true
      state.prevCacheReadTokens = null // 重置基线
    }
  }

  /** 获取当前状态（调试用） */
  getState(sessionKey: string): CacheBreakDetectionState | undefined {
    return this.states.get(sessionKey)
  }

  /** 清理指定会话的状态 */
  clearSession(sessionKey: string): void {
    this.states.delete(sessionKey)
  }
}

/** 便捷函数：对系统提示 + 工具列表计算组合哈希 */
export function hashPromptState(
  systemPrompt: string,
  tools: unknown[],
): { systemHash: number; toolsHash: number } {
  return {
    systemHash: djb2Hash(systemPrompt),
    toolsHash: djb2Hash(JSON.stringify(tools)),
  }
}
