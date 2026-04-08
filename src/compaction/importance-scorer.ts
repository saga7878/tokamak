import type { NormalizedMessage, ContentBlock } from '../types/message.js'
import { extractText } from '../utils/message-helpers.js'
import { estimateMessageTokens } from '../token/estimator.js'

/** 重要性评分维度 */
export type ImportanceDimension = {
  /** 用户意图分数：1.0 长文本用户消息，0.3 短用户消息，0 非用户消息 */
  userIntent: number
  /** 代码内容分数：检测代码关键字和反引号 */
  codeContent: number
  /** 工具结果分数：0.5 普通 tool_result，0.8 错误 tool_result */
  toolResults: number
  /** 思考块分数：0.2 如果包含 thinking block */
  thinkingBlocks: number
  /** 错误内容分数：检测错误关键字 */
  errorContent: number
  /** 时效性分数：越新的消息分数越高 */
  recency: number
}

/** 单条消息的重要性评分 */
export type MessageImportance = {
  uuid: string
  dimensions: ImportanceDimension
  /** 加权综合分数 0-1 */
  overall: number
  /** 建议动作 */
  action: 'keep' | 'summarize' | 'drop'
}

/** 重要性评分配置 */
export type ImportanceScorerConfig = {
  weights?: Partial<Record<keyof ImportanceDimension, number>>
  /** 综合分数高于此值标记为 keep（默认 0.7） */
  keepThreshold?: number
  /** 综合分数低于此值标记为 drop（默认 0.3） */
  dropThreshold?: number
}

const DEFAULT_WEIGHTS: Record<keyof ImportanceDimension, number> = {
  userIntent: 0.25,
  codeContent: 0.2,
  toolResults: 0.15,
  thinkingBlocks: 0.05,
  errorContent: 0.15,
  recency: 0.2,
}

export const DEFAULT_IMPORTANCE_CONFIG: Required<ImportanceScorerConfig> = {
  weights: DEFAULT_WEIGHTS,
  keepThreshold: 0.7,
  dropThreshold: 0.3,
}

/** 代码内容检测正则 */
const CODE_KEYWORDS_RE = /\b(function|class|import|export|const|let|def|async)\b|`[^`]+`/g

/** 错误内容检测正则 */
const ERROR_KEYWORDS_RE = /\b(Error|FAIL|failed|stack trace)\b/g

/**
 * 对消息列表进行内容重要性评分。
 *
 * 评分维度：
 * - userIntent: 用户意图（长文本用户消息权重高）
 * - codeContent: 代码内容检测
 * - toolResults: 工具结果（错误结果权重更高）
 * - thinkingBlocks: 思考块存在
 * - errorContent: 错误内容检测
 * - recency: 时效性衰减
 */
export function scoreMessageImportance(
  messages: NormalizedMessage[],
  config?: ImportanceScorerConfig,
): MessageImportance[] {
  if (messages.length === 0) return []

  const weights = { ...DEFAULT_WEIGHTS, ...config?.weights }
  const keepThreshold = config?.keepThreshold ?? DEFAULT_IMPORTANCE_CONFIG.keepThreshold
  const dropThreshold = config?.dropThreshold ?? DEFAULT_IMPORTANCE_CONFIG.dropThreshold
  const len = messages.length

  return messages.map((msg, i) => {
    const text = extractText(msg)
    const blocks = typeof msg.content === 'string' ? [] : (msg.content as ContentBlock[])

    // userIntent
    let userIntent = 0
    if (msg.role === 'user') {
      userIntent = text.length > 80 ? 1.0 : 0.3
    }

    // codeContent
    const codeMatches = text.match(CODE_KEYWORDS_RE)
    const codeContent = Math.min(1, (codeMatches?.length ?? 0) * 0.2)

    // toolResults
    let toolResults = 0
    for (const block of blocks) {
      if (block.type === 'tool_result') {
        const isError = 'is_error' in block && block.is_error === true
        toolResults = Math.max(toolResults, isError ? 0.8 : 0.5)
      }
    }

    // thinkingBlocks
    const thinkingBlocks = blocks.some(b => b.type === 'thinking') ? 0.2 : 0

    // errorContent
    const errorMatches = text.match(ERROR_KEYWORDS_RE)
    const errorContent = Math.min(1, (errorMatches?.length ?? 0) * 0.3)

    // recency: exp(-0.05 * (len-1-i))
    const recency = Math.exp(-0.05 * (len - 1 - i))

    const dimensions: ImportanceDimension = {
      userIntent,
      codeContent,
      toolResults,
      thinkingBlocks,
      errorContent,
      recency,
    }

    // 计算加权平均
    let totalWeight = 0
    let weightedSum = 0
    for (const key of Object.keys(weights) as Array<keyof ImportanceDimension>) {
      const w = weights[key] ?? 0
      totalWeight += w
      weightedSum += w * dimensions[key]
    }
    const overall = totalWeight > 0 ? weightedSum / totalWeight : 0

    // 确定动作
    let action: 'keep' | 'summarize' | 'drop'
    if (overall >= keepThreshold) {
      action = 'keep'
    } else if (overall <= dropThreshold) {
      action = 'drop'
    } else {
      action = 'summarize'
    }

    return { uuid: msg.uuid, dimensions, overall, action }
  })
}

/**
 * 根据重要性评分和 token 预算，选择保留的消息。
 * 按 overall 分数从高到低排序，累加 token 直到超出预算。
 * 保持 tool_use/tool_result 配对完整性：选中包含 tool_use 的消息时自动纳入对应 tool_result。
 */
export function computeMessagesToKeep(
  messages: NormalizedMessage[],
  scores: MessageImportance[],
  tokenBudget: number,
): NormalizedMessage[] {
  if (messages.length === 0 || tokenBudget <= 0) return []

  // 构建 uuid -> score 映射
  const scoreMap = new Map<string, number>()
  for (const s of scores) {
    scoreMap.set(s.uuid, s.overall)
  }

  // 构建 tool_use_id → 所在消息 index 的映射（双向查找，确保配对）
  const toolUseToMsgIndex = new Map<string, number>()
  const toolResultToMsgIndex = new Map<string, number>()
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!
    if (typeof msg.content === 'string') continue
    for (const block of msg.content as ContentBlock[]) {
      if (block.type === 'tool_use') {
        toolUseToMsgIndex.set((block as { id: string }).id, i)
      } else if (block.type === 'tool_result') {
        toolResultToMsgIndex.set((block as { tool_use_id: string }).tool_use_id, i)
      }
    }
  }

  // 按分数从高到低排序的索引
  const indexed = messages.map((msg, i) => ({
    msg,
    index: i,
    score: scoreMap.get(msg.uuid) ?? 0,
  }))
  indexed.sort((a, b) => b.score - a.score)

  // 贪心选择：按分数从高到低，累加 token，自动纳入配对消息
  const keptIndices = new Set<number>()
  let usedTokens = 0

  for (const item of indexed) {
    if (keptIndices.has(item.index)) continue
    const tokens = estimateMessageTokens(item.msg)
    if (usedTokens + tokens > tokenBudget) continue

    // 收集此消息及其配对消息
    const toAdd = [item.index]
    if (typeof item.msg.content !== 'string') {
      for (const block of item.msg.content as ContentBlock[]) {
        if (block.type === 'tool_use') {
          const resultIdx = toolResultToMsgIndex.get((block as { id: string }).id)
          if (resultIdx !== undefined && !keptIndices.has(resultIdx)) toAdd.push(resultIdx)
        } else if (block.type === 'tool_result') {
          const useIdx = toolUseToMsgIndex.get((block as { tool_use_id: string }).tool_use_id)
          if (useIdx !== undefined && !keptIndices.has(useIdx)) toAdd.push(useIdx)
        }
      }
    }

    // 计算配对的总 token 成本
    let pairTokens = 0
    for (const idx of toAdd) {
      if (!keptIndices.has(idx)) pairTokens += estimateMessageTokens(messages[idx]!)
    }

    if (usedTokens + pairTokens > tokenBudget) continue
    usedTokens += pairTokens
    for (const idx of toAdd) keptIndices.add(idx)
  }

  // 按原始顺序返回
  return messages.filter((_, i) => keptIndices.has(i))
}
