import type { NormalizedMessage } from '../../types/message.js'
import type { MicrocompactConfig, MicroCompactionResult, PendingCacheEdits } from '../../types/compaction.js'
import type { BaseLLMAdapter } from '../../types/adapter.js'
import { collectCompactableToolIds, partitionToolIds, clearToolResults } from './shared.js'

/**
 * Cache-edit 微压缩（Claude 专用）。
 *
 * 对应 Claude Code cachedMicrocompactPath()：
 *
 * 两条路径：
 *   1. 适配器支持 cache_edits → 生成 CacheEditInstruction 指令，消息不变（保持缓存前缀热）
 *   2. 适配器不支持 → 直接清空消息内容（降级，与时间微压缩行为相同但基于数量触发）
 *
 * 与时间微压缩的区别：
 *   - 时间微压缩：缓存已冷（>60min 未交互），直接改消息
 *   - Cache-edit 微压缩：缓存仍热，通过 API 侧删除减少 token 而不破坏前缀缓存
 */
export function runCacheEditMicrocompact(
  messages: NormalizedMessage[],
  adapter: BaseLLMAdapter,
  config: MicrocompactConfig['cacheEdit'],
): MicroCompactionResult {
  if (!config.enabled) {
    return { compacted: false, messages, clearedCount: 0 }
  }

  const compactableIds = collectCompactableToolIds(messages)

  // 未超过触发阈值，不压缩
  if (compactableIds.length <= config.triggerThreshold) {
    return { compacted: false, messages, clearedCount: 0 }
  }

  const { clearSet } = partitionToolIds(compactableIds, config.keepRecent)
  if (clearSet.size === 0) {
    return { compacted: false, messages, clearedCount: 0 }
  }

  // ── 路径 1: 适配器支持 cache_edits API ──
  // 生成 PendingCacheEdits 结构，包含基线追踪值（来自 Claude Code microCompact.ts:373-392）
  // 消息内容不变（保持前缀缓存热），
  // 由 ContextWindowManager 将 pendingCacheEdits 附加到 API 调用参数中
  if (adapter.supportsCacheEditing()) {
    const deletedToolIds = Array.from(clearSet)

    const pendingCacheEdits: PendingCacheEdits = {
      trigger: 'auto',
      deletedToolIds,
      baselineCacheDeletedTokens: 0,
    }
    return {
      compacted: true,
      messages, // 消息不变！
      clearedCount: deletedToolIds.length,
      pendingCacheEdits,
    }
  }

  // ── 路径 2: 降级 — 直接清空消息内容 ──
  const { messages: newMessages, clearedCount } = clearToolResults(messages, clearSet)
  if (clearedCount === 0) return { compacted: false, messages, clearedCount: 0 }

  return { compacted: true, messages: newMessages, clearedCount }
}
