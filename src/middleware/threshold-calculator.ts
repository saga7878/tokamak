import type { BaseLLMAdapter } from '../types/adapter.js'
import type { ContextWindowThresholds } from '../types/context.js'

/**
 * 自动压缩阈值常量（来自 Claude Code autoCompact.ts）
 */
const AUTOCOMPACT_BUFFER_TOKENS = 13_000
const WARNING_THRESHOLD_BUFFER_TOKENS = 20_000
const ERROR_THRESHOLD_BUFFER_TOKENS = 20_000
const MANUAL_COMPACT_BUFFER_TOKENS = 3_000
const MAX_COMPACT_OUTPUT_TOKENS = 20_000

export type TokenWarningState = {
  percentLeft: number
  isAboveWarningThreshold: boolean
  isAboveErrorThreshold: boolean
  isAboveAutoCompactThreshold: boolean
  isAboveBlockingLimit: boolean
}

export type ThresholdCalculatorConfig = {
  adapter: BaseLLMAdapter
  model: string
  bufferTokens?: number | undefined
}

/**
 * 上下文窗口阈值计算器。
 *
 * 从 ContextWindowManager 提取的纯计算逻辑。
 * 支持环境变量覆盖（来自 Claude Code）：
 *   - CLAUDE_CODE_AUTO_COMPACT_WINDOW: 覆盖有效上下文窗口大小
 *   - CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: 按百分比设置 autoCompact 阈值
 */
export class ThresholdCalculator {
  private adapter: BaseLLMAdapter
  private model: string
  private bufferTokens: number | undefined

  constructor(config: ThresholdCalculatorConfig) {
    this.adapter = config.adapter
    this.model = config.model
    this.bufferTokens = config.bufferTokens
  }

  getThresholds(): ContextWindowThresholds & { effectiveWindow: number } {
    const modelConfig = this.adapter.getModelConfig(this.model)
    const reservedForOutput = Math.min(modelConfig.maxOutputTokens, MAX_COMPACT_OUTPUT_TOKENS)

    const envWindow = parseEnvInt('CLAUDE_CODE_AUTO_COMPACT_WINDOW')
    let contextWindow = modelConfig.contextWindowSize
    if (envWindow !== undefined) {
      contextWindow = Math.min(contextWindow, envWindow)
    }
    const effectiveWindow = contextWindow - reservedForOutput

    const normalThreshold = effectiveWindow - (this.bufferTokens ?? AUTOCOMPACT_BUFFER_TOKENS)
    const envPct = parseEnvFloat('CLAUDE_AUTOCOMPACT_PCT_OVERRIDE')
    let autoCompactThreshold = normalThreshold
    if (envPct !== undefined && envPct > 0 && envPct <= 100) {
      const percentageThreshold = Math.floor(effectiveWindow * (envPct / 100))
      autoCompactThreshold = Math.min(percentageThreshold, normalThreshold)
    }

    return {
      effectiveWindow,
      autoCompactThreshold,
      warningThreshold: effectiveWindow - WARNING_THRESHOLD_BUFFER_TOKENS,
      errorThreshold: effectiveWindow - ERROR_THRESHOLD_BUFFER_TOKENS,
      blockingLimit: effectiveWindow - MANUAL_COMPACT_BUFFER_TOKENS,
    }
  }

  getWarningState(estimatedTokens: number): TokenWarningState {
    const thresholds = this.getThresholds()
    const percentLeft =
      ((thresholds.effectiveWindow - estimatedTokens) / thresholds.effectiveWindow) * 100

    return {
      percentLeft: Math.max(0, percentLeft),
      isAboveWarningThreshold: estimatedTokens >= thresholds.warningThreshold,
      isAboveErrorThreshold: estimatedTokens >= thresholds.errorThreshold,
      isAboveAutoCompactThreshold: estimatedTokens >= thresholds.autoCompactThreshold,
      isAboveBlockingLimit: estimatedTokens >= thresholds.blockingLimit,
    }
  }
}

/** 解析环境变量为正整数，无效则返回 undefined */
function parseEnvInt(name: string): number | undefined {
  const val = typeof process !== 'undefined' ? process.env[name] : undefined
  if (val === undefined || val === '') return undefined
  const n = parseInt(val, 10)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/** 解析环境变量为正浮点数，无效则返回 undefined */
function parseEnvFloat(name: string): number | undefined {
  const val = typeof process !== 'undefined' ? process.env[name] : undefined
  if (val === undefined || val === '') return undefined
  const n = parseFloat(val)
  return Number.isFinite(n) && n > 0 ? n : undefined
}
