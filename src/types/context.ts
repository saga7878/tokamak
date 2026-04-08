export type ModelContextConfig = {
  contextWindowSize: number
  maxOutputTokens: number
  /** 压缩摘要的最大输出 token（来自 Claude Code: p99.99 为 17387，取 20000） */
  maxCompactOutputTokens: number
}

export type TokenUsageSnapshot = {
  inputTokens: number
  cacheCreationTokens: number
  cacheReadTokens: number
  outputTokens: number
  timestamp: Date
}

/**
 * 计算方式（来自 Claude Code autoCompact.ts）：
 *   effectiveWindow      = contextWindowSize - min(maxOutputTokens, 20_000)
 *   autoCompactThreshold = effectiveWindow - 13_000  (AUTOCOMPACT_BUFFER_TOKENS)
 *   warningThreshold     = effectiveWindow - 20_000  (WARNING_THRESHOLD_BUFFER_TOKENS)
 *   blockingLimit        = effectiveWindow - 3_000   (MANUAL_COMPACT_BUFFER_TOKENS)
 */
export type ContextWindowThresholds = {
  effectiveWindow: number
  autoCompactThreshold: number
  warningThreshold: number
  /** 来自 Claude Code ERROR_THRESHOLD_BUFFER_TOKENS（独立于 warning） */
  errorThreshold: number
  blockingLimit: number
}

export type ContextWindowState = {
  config: ModelContextConfig
  thresholds: ContextWindowThresholds
  lastUsage: TokenUsageSnapshot | null
  estimatedCurrentUsage: number
}
