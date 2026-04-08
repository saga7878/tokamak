/**
 * 三层缓存分区范围：
 *   global  — 跨用户共享的静态内容（系统提示静态部分，极少变化）
 *   org     — 组织级别共享（工具 Schema、配置，会话内稳定）
 *   session — 会话级临时缓存（消息历史，每轮可能变化）
 */
export type CacheScope = 'global' | 'org' | 'session'

/** 系统提示中的分隔符，global 缓存内容放在它之前，动态内容放在它之后 */
export const SYSTEM_PROMPT_DYNAMIC_BOUNDARY = '__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__'

/** 缓存命中率下降检测阈值（来自 Claude Code promptCacheBreakDetection.ts） */
export const CACHE_BREAK_MIN_TOKEN_DROP = 2_000      // 绝对下降低于此值不报警
export const CACHE_BREAK_RELATIVE_THRESHOLD = 0.05   // 相对下降超过 5% 才报警

export const CACHE_TTL_5MIN_MS  = 5 * 60 * 1_000
export const CACHE_TTL_1HOUR_MS = 60 * 60 * 1_000

export type CachePartition = {
  scope: CacheScope
  content: string
  tokenCount: number
  /** 内容稳定性评分 0-1，越高越适合高层缓存 */
  stabilityScore: number
  lastCheckedAt: Date
  contentHash: number
}

export type CacheBreakDetectionState = {
  sessionKey: string
  systemHash: number
  toolsHash: number
  prevCacheReadTokens: number | null
  /** true = 主动执行了 microcompact/compaction，预期 cacheReadTokens 下降，不应报警 */
  cacheDeletionsPending: boolean
  compactionPending: boolean
  callCount: number
}

export type CacheBreakEvent = {
  sessionKey: string
  tokenDrop: number
  relativeDrop: number
  callCount: number
}

/** 内容变化历史，用于 StabilityAnalyzer 计算稳定性评分 */
export type ContentChangeHistory = {
  key: string
  totalObservations: number
  changes: number
  roundsSinceLastChange: number
  stableRoundsCount: number
}
