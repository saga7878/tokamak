import type { NormalizedMessage } from '../../types/message.js'
import type { MicrocompactConfig, MicroCompactionResult } from '../../types/compaction.js'
import {
  COMPACTABLE_TOOLS as _COMPACTABLE_TOOLS,
  collectCompactableToolIds,
  partitionToolIds,
  clearToolResults,
} from './shared.js'

// Re-export 以保持 src/index.ts 的公共 API 不变
export const COMPACTABLE_TOOLS = _COMPACTABLE_TOOLS

/**
 * 时间基础微压缩。
 *
 * 触发条件（移植自 Claude Code maybeTimeBasedMicrocompact）：
 *   - 距上次 assistant 消息超过 gapThresholdMinutes（默认 60 分钟）
 *   - 有可清空的工具结果（COMPACTABLE_TOOLS 中的工具）
 *
 * 清空策略：
 *   - 保留最近 keepRecent 条可压缩工具结果（默认 5）
 *   - 将其余工具结果内容替换为 CLEARED_TOOL_RESULT_MARKER
 *   - 不修改消息结构（只替换 content）
 *
 * 不修改 cache_control（缓存已过期，不需要维持 cache 前缀）。
 */
export function runTimeBasedMicrocompact(
  messages: NormalizedMessage[],
  config: MicrocompactConfig['timeBased'],
): MicroCompactionResult {
  if (!config.enabled) {
    return { compacted: false, messages, clearedCount: 0 }
  }

  // 检查距上次 assistant 消息的时间间隔
  const lastAssistant = messages.findLast(m => m.role === 'assistant')
  if (!lastAssistant) {
    return { compacted: false, messages, clearedCount: 0 }
  }

  const gapMinutes = (Date.now() - lastAssistant.timestamp.getTime()) / 60_000
  if (!Number.isFinite(gapMinutes) || gapMinutes < config.gapThresholdMinutes) {
    return { compacted: false, messages, clearedCount: 0 }
  }

  // 收集所有可压缩工具的 tool_use_id（按出现顺序）
  const compactableIds = collectCompactableToolIds(messages)
  if (compactableIds.length === 0) {
    return { compacted: false, messages, clearedCount: 0 }
  }

  const { clearSet } = partitionToolIds(compactableIds, config.keepRecent)
  if (clearSet.size === 0) {
    return { compacted: false, messages, clearedCount: 0 }
  }

  const { messages: newMessages, clearedCount } = clearToolResults(messages, clearSet)
  if (clearedCount === 0) {
    return { compacted: false, messages, clearedCount: 0 }
  }

  return { compacted: true, messages: newMessages, clearedCount }
}
