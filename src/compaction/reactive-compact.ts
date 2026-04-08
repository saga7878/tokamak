import type { NormalizedMessage } from '../types/message.js'
import type { CompactionResult, QuerySource } from '../types/compaction.js'
import type { BaseLLMAdapter } from '../types/adapter.js'
import { fullCompact } from './full/compactor.js'
import type { FullCompactOptions } from './full/compactor.js'

/**
 * Reactive Compaction — API 返回 413/prompt_too_long 时触发的被动压缩。
 *
 * 来自 Claude Code query.ts:1119-1166：
 * 当 API 返回 prompt_too_long 错误时，尝试压缩后重试。
 * 与 auto-compact 的区别：
 *   - auto-compact 是预防性的（token 接近阈值时主动触发）
 *   - reactive-compact 是被动的（API 已经拒绝了请求，必须压缩才能继续）
 *
 * 使用场景：
 *   - API 返回 HTTP 413 或 prompt_too_long 错误
 *   - 上下文窗口估算不准确导致 auto-compact 未能提前触发
 *   - 外部系统注入了大量内容导致 token 突增
 */

export type ReactiveCompactOptions = {
  /** 是否已在本次查询链中尝试过（防止循环） */
  hasAttempted: boolean
  /** 查询来源 */
  querySource?: QuerySource
  /** 全量压缩选项 */
  compactOptions?: Omit<FullCompactOptions, 'trigger'>
}

export type ReactiveCompactResult = {
  success: boolean
  result?: CompactionResult
}

/**
 * Prompt-too-long 错误检测。
 * 来自 Claude Code services/api/errors.ts:63-76。
 */
export const PROMPT_TOO_LONG_ERROR_MESSAGE = 'Prompt is too long'

export function isPromptTooLongError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error)
  return (
    msg.includes('prompt_too_long') ||
    msg.includes('prompt is too long') ||
    msg.includes(PROMPT_TOO_LONG_ERROR_MESSAGE) ||
    msg.includes('context_length_exceeded') ||
    msg.includes('maximum context length') ||
    // HTTP 413 状态码
    msg.includes('413') ||
    msg.includes('Request Entity Too Large')
  )
}

/**
 * 尝试 reactive compaction（来自 Claude Code query.ts:1119-1166 tryReactiveCompact）。
 *
 * @param messages 当前消息列表
 * @param adapter LLM 适配器
 * @param options 配置选项
 * @returns 压缩结果，success=false 表示无法恢复
 */
export async function tryReactiveCompact(
  messages: NormalizedMessage[],
  adapter: BaseLLMAdapter,
  options: ReactiveCompactOptions,
): Promise<ReactiveCompactResult> {
  // 防止循环：已尝试过一次就不再重试
  if (options.hasAttempted) {
    return { success: false }
  }

  // 消息太少无法压缩
  if (messages.length < 3) {
    return { success: false }
  }

  try {
    const result = await fullCompact(messages, adapter, {
      ...options.compactOptions,
      trigger: 'auto',
    })

    return { success: true, result }
  } catch {
    // 压缩本身也失败了，无法恢复
    return { success: false }
  }
}
