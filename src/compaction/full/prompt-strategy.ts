/**
 * Claude 压缩 prompt 策略 — 对 `./prompt-builder.ts` 中的遗留函数的字节相等包装器。
 * 此文件是默认策略，也是解析链末端的硬编码降级方案。
 *
 * 参见 docs/superpowers/specs/2026-04-08-compact-prompt-strategy-design.md §3.2。
 */

import type {
  CompactPromptStrategy,
  CompactPromptOptions,
  IncrementalCompactPromptOptions,
} from '../../types/compaction.js'
import {
  buildCompactPrompt,
  buildPartialCompactPrompt,
  buildIncrementalCompactPrompt,
} from './prompt-builder.js'

/**
 * 把可选的 `customInstructions` 和 `dedupAnnotation` 合并为一个字符串，
 * 传递给遗留的 `buildCompactPrompt` 函数族。
 * 如果两者都为空，返回 `undefined`，保留遗留行为（不产生"Additional Instructions"段）。
 */
export function joinInstructions(
  customInstructions: string | undefined,
  dedupAnnotation: string | undefined,
): string | undefined {
  const parts = [customInstructions, dedupAnnotation].filter((p): p is string => !!p)
  if (parts.length === 0) return undefined
  return parts.join('')
}

export const claudeCompactPromptStrategy: CompactPromptStrategy = {
  name: 'claude',
  buildFull(opts: CompactPromptOptions): string {
    return buildCompactPrompt(joinInstructions(opts.customInstructions, opts.dedupAnnotation))
  },
  buildPartial(opts: CompactPromptOptions): string {
    return buildPartialCompactPrompt(joinInstructions(opts.customInstructions, opts.dedupAnnotation))
  },
  buildIncremental(opts: IncrementalCompactPromptOptions): string {
    return buildIncrementalCompactPrompt(
      opts.previousSummary,
      joinInstructions(opts.customInstructions, opts.dedupAnnotation),
    )
  },
}
