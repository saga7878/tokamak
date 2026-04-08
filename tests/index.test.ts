/**
 * Test that the main index.ts exports are accessible.
 * This test primarily exists to ensure the export statements execute (coverage).
 */
import { describe, it, expect } from 'vitest'
import {
  // Main middleware
  ContextWindowManager,
  // Adapters
  BaseLLMAdapter,
  AnthropicAdapter,
  OpenAIAdapter,
  // Compaction
  CompactionCoordinator,
  fullCompact,
  compactWithSessionMemory,
  runTimeBasedMicrocompact,
  runCacheEditMicrocompact,
  tryReactiveCompact,
  isPromptTooLongError,
  PROMPT_TOO_LONG_ERROR_MESSAGE,
  calculateMessagesToKeepIndex,
  adjustIndexToPreserveAPIInvariants,
  partialCompact,
  claudeCompactPromptStrategy,
  openaiCompactPromptStrategy,
  // Cache
  CachePartitionManager,
  CacheBreakDetector,
  StabilityAnalyzer,
  hashPromptState,
  // Token
  TokenCounter,
  roughTokenCount,
  estimateMessageTokens,
  estimateMessagesTokens,
  bytesPerTokenForFileType,
  // Session memory
  SessionMemoryExtractor,
  DEFAULT_SESSION_MEMORY_EXTRACTION_CONFIG,
  // Semantic
  SemanticDedupScorer,
  cosineSimilarity,
  computeSimilarityMatrix,
  // Utils
  groupMessagesByApiRound,
  flattenApiRounds,
  extractText,
  hasTextContent,
  stripImages,
  hasThinkingBlocks,
  anyHasThinkingBlocks,
  buildPostCompactMessages,
  ensureToolResultPairing,
  CLEARED_TOOL_RESULT_MARKER,
  createCompactBoundaryMessage,
  analyzeContext,
  djb2Hash,
  hashObject,
  // Telemetry
  noopEmitter,
  // Prompt builders
  buildCompactPrompt,
  buildPartialCompactPrompt,
  // Post-compact
  PostCompactCleanupChain,
  CompactHookManager,
  injectPostCompactAttachments,
  stripReinjectedAttachments,
  DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG,
  POST_COMPACT_MAX_FILES_TO_RESTORE,
  POST_COMPACT_TOKEN_BUDGET,
  POST_COMPACT_MAX_TOKENS_PER_FILE,
  POST_COMPACT_MAX_TOKENS_PER_SKILL,
  POST_COMPACT_SKILLS_TOKEN_BUDGET,
  formatCompactSummary,
  wrapSummaryAsContext,
  // Constants
  DEFAULT_SESSION_MEMORY_CONFIG,
  DEFAULT_MICROCOMPACT_CONFIG,
  SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
  CACHE_BREAK_MIN_TOKEN_DROP,
  CACHE_BREAK_RELATIVE_THRESHOLD,
  CACHE_TTL_5MIN_MS,
  CACHE_TTL_1HOUR_MS,
} from '../src/index.js'

describe('src/index.ts exports', () => {
  it('exports ContextWindowManager class', () => {
    expect(ContextWindowManager).toBeDefined()
    expect(typeof ContextWindowManager).toBe('function')
  })

  it('exports BaseLLMAdapter class', () => {
    expect(BaseLLMAdapter).toBeDefined()
  })

  it('exports AnthropicAdapter and OpenAIAdapter', () => {
    expect(AnthropicAdapter).toBeDefined()
    expect(OpenAIAdapter).toBeDefined()
  })

  it('exports compaction functions', () => {
    expect(CompactionCoordinator).toBeDefined()
    expect(fullCompact).toBeDefined()
    expect(compactWithSessionMemory).toBeDefined()
    expect(runTimeBasedMicrocompact).toBeDefined()
    expect(runCacheEditMicrocompact).toBeDefined()
    expect(tryReactiveCompact).toBeDefined()
    expect(isPromptTooLongError).toBeDefined()
    expect(PROMPT_TOO_LONG_ERROR_MESSAGE).toBe('Prompt is too long')
    expect(calculateMessagesToKeepIndex).toBeDefined()
    expect(adjustIndexToPreserveAPIInvariants).toBeDefined()
    expect(partialCompact).toBeDefined()
  })

  it('exports compact prompt strategies', () => {
    expect(claudeCompactPromptStrategy).toBeDefined()
    expect(claudeCompactPromptStrategy.name).toBe('claude')
    expect(openaiCompactPromptStrategy).toBeDefined()
    expect(openaiCompactPromptStrategy.name).toBe('openai')
  })

  it('exports cache utilities', () => {
    expect(CachePartitionManager).toBeDefined()
    expect(CacheBreakDetector).toBeDefined()
    expect(StabilityAnalyzer).toBeDefined()
    expect(hashPromptState).toBeDefined()
  })

  it('exports token utilities', () => {
    expect(TokenCounter).toBeDefined()
    expect(typeof roughTokenCount).toBe('function')
    expect(typeof estimateMessageTokens).toBe('function')
    expect(typeof estimateMessagesTokens).toBe('function')
    expect(typeof bytesPerTokenForFileType).toBe('function')
  })

  it('exports session memory utilities', () => {
    expect(SessionMemoryExtractor).toBeDefined()
    expect(DEFAULT_SESSION_MEMORY_EXTRACTION_CONFIG).toBeDefined()
  })

  it('exports semantic utilities', () => {
    expect(SemanticDedupScorer).toBeDefined()
    expect(typeof cosineSimilarity).toBe('function')
    expect(typeof computeSimilarityMatrix).toBe('function')
  })

  it('exports message helpers', () => {
    expect(typeof extractText).toBe('function')
    expect(typeof hasTextContent).toBe('function')
    expect(typeof stripImages).toBe('function')
    expect(typeof hasThinkingBlocks).toBe('function')
    expect(typeof anyHasThinkingBlocks).toBe('function')
    expect(typeof buildPostCompactMessages).toBe('function')
    expect(typeof ensureToolResultPairing).toBe('function')
    expect(CLEARED_TOOL_RESULT_MARKER).toBe('[Old tool result content cleared]')
    expect(typeof createCompactBoundaryMessage).toBe('function')
    expect(typeof analyzeContext).toBe('function')
    expect(typeof djb2Hash).toBe('function')
    expect(typeof hashObject).toBe('function')
    expect(typeof groupMessagesByApiRound).toBe('function')
    expect(typeof flattenApiRounds).toBe('function')
  })

  it('exports telemetry', () => {
    expect(typeof noopEmitter).toBe('function')
  })

  it('exports prompt builders', () => {
    expect(typeof buildCompactPrompt).toBe('function')
    expect(typeof buildPartialCompactPrompt).toBe('function')
  })

  it('exports post-compact utilities', () => {
    expect(PostCompactCleanupChain).toBeDefined()
    expect(CompactHookManager).toBeDefined()
    expect(typeof injectPostCompactAttachments).toBe('function')
    expect(typeof stripReinjectedAttachments).toBe('function')
    expect(DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG).toBeDefined()
    expect(POST_COMPACT_MAX_FILES_TO_RESTORE).toBe(5)
    expect(POST_COMPACT_TOKEN_BUDGET).toBe(50_000)
    expect(POST_COMPACT_MAX_TOKENS_PER_FILE).toBe(5_000)
    expect(POST_COMPACT_MAX_TOKENS_PER_SKILL).toBe(5_000)
    expect(POST_COMPACT_SKILLS_TOKEN_BUDGET).toBe(25_000)
    expect(typeof formatCompactSummary).toBe('function')
    expect(typeof wrapSummaryAsContext).toBe('function')
  })

  it('exports constants', () => {
    expect(DEFAULT_SESSION_MEMORY_CONFIG).toBeDefined()
    expect(DEFAULT_MICROCOMPACT_CONFIG).toBeDefined()
    expect(SYSTEM_PROMPT_DYNAMIC_BOUNDARY).toBe('__SYSTEM_PROMPT_DYNAMIC_BOUNDARY__')
    expect(CACHE_BREAK_MIN_TOKEN_DROP).toBe(2_000)
    expect(CACHE_BREAK_RELATIVE_THRESHOLD).toBe(0.05)
    expect(CACHE_TTL_5MIN_MS).toBe(5 * 60 * 1_000)
    expect(CACHE_TTL_1HOUR_MS).toBe(60 * 60 * 1_000)
  })
})
