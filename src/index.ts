/**
 * context-compact — Context Window Manager
 *
 * 将 Compact 策略（语义感知递归摘要 + micro-compact）与三层 Prompt Cache 分区
 * （global / org / session）组合的上下文管理中间件，支持任何 LLM 接入。
 *
 * 核心接口：
 *   ContextWindowManager — 主中间件类，在每次 API 调用前后调用
 *   AnthropicAdapter     — Anthropic/Claude 适配器
 *   OpenAIAdapter        — OpenAI 适配器
 *   BaseLLMAdapter       — 自定义适配器基类
 *
 * 快速开始：
 *   import Anthropic from '@anthropic-ai/sdk'
 *   import { ContextWindowManager, AnthropicAdapter } from 'context-compact'
 *
 *   const adapter = new AnthropicAdapter({ client: new Anthropic(), model: 'claude-sonnet-4-6' })
 *   const manager = new ContextWindowManager({ adapter, model: 'claude-sonnet-4-6', autoCompact: true, ... })
 *
 *   // 每次 API 调用前
 *   const { messages } = await manager.prepareMessages(history, { sessionKey: 'my-session' })
 *
 *   // 调用 API ...
 *
 *   // 每次 API 响应后
 *   manager.afterApiCall('my-session', { inputTokens, cacheReadTokens, cacheCreationTokens, outputTokens, timestamp: new Date() })
 */

// ── 主中间件 ──────────────────────────────────────────────────────────────────
export { ContextWindowManager } from './middleware/context-manager.js'
export type {
  ContextManagerConfig,
  PrepareMessagesOptions,
  PreparedContext,
  TokenWarningState,
} from './middleware/context-manager.js'

// ── 适配器 ────────────────────────────────────────────────────────────────────
export { BaseLLMAdapter } from './types/adapter.js'
export type { GenerateSummaryOptions, TokenCountResult } from './types/adapter.js'
export { AnthropicAdapter } from './adapters/anthropic.js'
export type { AnthropicAdapterOptions } from './adapters/anthropic.js'
export { OpenAIAdapter } from './adapters/openai.js'
export type { OpenAIAdapterOptions } from './adapters/openai.js'

// ── 核心类型 ──────────────────────────────────────────────────────────────────
export type {
  NormalizedMessage,
  MessageRole,
  ContentBlock,
  TextBlock,
  ToolUseBlock,
  ToolResultBlock,
  ImageBlock,
  ThinkingBlock,
  RedactedThinkingBlock,
  CompactBoundaryMessage,
  ApiRound,
} from './types/message.js'

export type {
  ModelContextConfig,
  TokenUsageSnapshot,
  ContextWindowThresholds,
  ContextWindowState,
} from './types/context.js'

export type {
  CacheScope,
  CachePartition,
  CacheBreakDetectionState,
  CacheBreakEvent,
  ContentChangeHistory,
} from './types/cache.js'
export {
  SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  CACHE_BREAK_MIN_TOKEN_DROP,
  CACHE_BREAK_RELATIVE_THRESHOLD,
  CACHE_TTL_5MIN_MS,
  CACHE_TTL_1HOUR_MS,
} from './types/cache.js'

export type {
  CompactionResult,
  MicroCompactionResult,
  SessionMemoryCompactConfig,
  MicrocompactConfig,
  CompactionQualityScore,
  CompactionUsage,
  PartialCompactionDirection,
  PartialCompactOptions,
  CacheEditInstruction,
  PendingCacheEdits,
  PinnedCacheEdit,
  RecompactionInfo,
  QuerySource,
} from './types/compaction.js'
export {
  DEFAULT_SESSION_MEMORY_CONFIG,
  DEFAULT_MICROCOMPACT_CONFIG,
} from './types/compaction.js'

// ── 压缩模块（可单独使用） ─────────────────────────────────────────────────────
export { CompactionCoordinator } from './compaction/index.js'
export type { CompactionCoordinatorConfig, CompactionCoordinatorResult } from './compaction/index.js'
export { fullCompact, partialCompact } from './compaction/full/compactor.js'
export { compactWithSessionMemory } from './compaction/session-memory/compactor.js'
export { runTimeBasedMicrocompact, COMPACTABLE_TOOLS } from './compaction/micro/time-based.js'
export { runCacheEditMicrocompact } from './compaction/micro/cache-edit.js'
export {
  tryReactiveCompact,
  isPromptTooLongError,
  PROMPT_TOO_LONG_ERROR_MESSAGE,
} from './compaction/reactive-compact.js'
export type { ReactiveCompactOptions, ReactiveCompactResult } from './compaction/reactive-compact.js'
export {
  calculateMessagesToKeepIndex,
} from './compaction/session-memory/index-calculator.js'
export { adjustIndexToPreserveAPIInvariants } from './compaction/session-memory/invariant-adjuster.js'

// ── 可插拔 Compact Prompt 策略 ─────────────────────────────────────────────────
export type {
  CompactPromptStrategy,
  CompactPromptOptions,
  IncrementalCompactPromptOptions,
} from './types/compaction.js'
export { claudeCompactPromptStrategy } from './compaction/full/prompt-strategy.js'
export { openaiCompactPromptStrategy } from './compaction/full/prompt-strategy-openai.js'

// ── 缓存模块（可单独使用） ─────────────────────────────────────────────────────
export { CachePartitionManager } from './cache/partition-manager.js'
export { CacheBreakDetector, hashPromptState } from './cache/breakpoint-detector.js'
export { StabilityAnalyzer } from './cache/stability-analyzer.js'

// ── Token 计数（可单独使用） ───────────────────────────────────────────────────
export { TokenCounter } from './token/counter.js'
export {
  roughTokenCount,
  estimateMessageTokens,
  estimateMessagesTokens,
  bytesPerTokenForFileType,
} from './token/estimator.js'

// ── Session Memory 提取（可选） ────────────────────────────────────────────────
export { SessionMemoryExtractor, DEFAULT_SESSION_MEMORY_EXTRACTION_CONFIG } from './session-memory/extraction.js'
export type { SessionMemoryExtractionConfig } from './session-memory/extraction.js'

// ── 语义模块（可选，需要 embedder） ───────────────────────────────────────────
export { SemanticDedupScorer } from './semantic/dedup-scorer.js'
export type { MessageImportanceScore, SemanticDedupConfig } from './semantic/dedup-scorer.js'
export { cosineSimilarity, computeSimilarityMatrix } from './semantic/similarity.js'

// ── 工具函数 ──────────────────────────────────────────────────────────────────
export {
  groupMessagesByApiRound,
  flattenApiRounds,
} from './utils/grouping.js'
export {
  getContentBlocks,
  extractText,
  hasTextContent,
  stripImages,
  hasThinkingBlocks,
  anyHasThinkingBlocks,
  buildPostCompactMessages,
  ensureToolResultPairing,
  CLEARED_TOOL_RESULT_MARKER,
  createCompactBoundaryMessage,
} from './utils/message-helpers.js'
export { analyzeContext } from './utils/context-analyzer.js'
export type { ContextAnalysis } from './utils/context-analyzer.js'
export { djb2Hash, hashObject } from './utils/hash.js'

// ── 遥测（可选） ────────────────────────────────────────────────────────────
export { noopEmitter } from './telemetry/events.js'
export type {
  TelemetryEmitter,
  CompactTelemetryEvent,
  FullCompactEvent,
  MicroCompactEvent,
  SessionMemoryCompactEvent,
  PartialCompactEvent,
  AutoCompactFailedEvent,
} from './telemetry/events.js'
export { buildCompactPrompt, buildPartialCompactPrompt } from './compaction/full/prompt-builder.js'
export { PostCompactCleanupChain } from './compaction/post-compact-cleanup.js'
export type { CleanupContext, CleanupCallback } from './compaction/post-compact-cleanup.js'
export { CompactHookManager } from './compaction/compact-hooks.js'
export type { CompactHookContext, PreCompactHook, PostCompactHook } from './compaction/compact-hooks.js'
export {
  injectPostCompactAttachments,
  stripReinjectedAttachments,
  DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG,
  POST_COMPACT_MAX_FILES_TO_RESTORE,
  POST_COMPACT_TOKEN_BUDGET,
  POST_COMPACT_MAX_TOKENS_PER_FILE,
  POST_COMPACT_MAX_TOKENS_PER_SKILL,
  POST_COMPACT_SKILLS_TOKEN_BUDGET,
} from './compaction/post-compact-attachments.js'
export type { PostCompactAttachmentConfig, FileAttachment, AttachmentType } from './compaction/post-compact-attachments.js'
export { formatCompactSummary, wrapSummaryAsContext } from './compaction/full/summary-formatter.js'

// ── 增量压缩（B1） ──────────────────────────────────────────────────────────
export { incrementalCompact } from './compaction/full/incremental-compactor.js'
export type { IncrementalCompactOptions } from './compaction/full/incremental-compactor.js'
export { buildIncrementalCompactPrompt, buildDedupAnnotation } from './compaction/full/prompt-builder.js'

// ── 工具去重（C4） ──────────────────────────────────────────────────────────
export { runToolDedup } from './compaction/tool-dedup.js'
export type { ToolDedupConfig, ToolDedupResult } from './compaction/tool-dedup.js'

// ── 内容重要性评分（B2） ─────────────────────────────────────────────────────
export { scoreMessageImportance, computeMessagesToKeep, DEFAULT_IMPORTANCE_CONFIG } from './compaction/importance-scorer.js'
export type { ImportanceDimension, MessageImportance, ImportanceScorerConfig } from './compaction/importance-scorer.js'

// ── 自适应 Token 预算（B3） ──────────────────────────────────────────────────
export { AdaptiveTokenBudget, DEFAULT_ADAPTIVE_BUDGET_CONFIG } from './token/adaptive-budget.js'
export type { TokenUsageSample, AdaptiveBudgetConfig, AdaptiveBudgetState } from './token/adaptive-budget.js'

// ── 压缩质量评估（B4） ──────────────────────────────────────────────────────
export { evaluateCompactionQuality, DEFAULT_QUALITY_EVALUATOR_CONFIG } from './compaction/quality-evaluator.js'
export type { QualityEvaluatorConfig, QualityEvaluationResult } from './compaction/quality-evaluator.js'

// ── 微压缩共享模块（A3） ────────────────────────────────────────────────────
export { collectCompactableToolIds, partitionToolIds, clearToolResults } from './compaction/micro/shared.js'

// ── 对话树（C1） ────────────────────────────────────────────────────────────
export { ConversationTreeManager } from './context/conversation-tree.js'
export type {
  BranchId,
  ConversationTreeNode,
  BranchMetadata,
  BranchCompactionState,
} from './types/tree.js'

// ── 异步压缩（C3） ──────────────────────────────────────────────────────────
export { AsyncCompactionScheduler, DEFAULT_ASYNC_COMPACTION_CONFIG } from './compaction/async-scheduler.js'
export type { AsyncCompactionTask, AsyncCompactionConfig } from './compaction/async-scheduler.js'

// ── 跨会话记忆（C2，带 enabled 开关） ────────────────────────────────────────
export { InMemoryStore, FileStore } from './memory/memory-store.js'
export { MemoryExtractor } from './memory/memory-extractor.js'
export type { ExtractedMemory } from './memory/memory-extractor.js'
export { MemoryRetriever } from './memory/memory-retriever.js'
export { DEFAULT_CROSS_SESSION_MEMORY_CONFIG } from './types/memory.js'
export type {
  MemoryStore,
  MemoryEntry,
  MemoryMetadata,
  MemoryCategory,
  CrossSessionMemoryConfig,
  MemorySearchResult,
} from './types/memory.js'
