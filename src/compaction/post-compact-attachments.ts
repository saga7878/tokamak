import type { NormalizedMessage, ContentBlock } from '../types/message.js'
import { roughTokenCount } from '../token/estimator.js'
import { createUUID } from '../utils/message-helpers.js'

/**
 * Post-compact 附件重注入常量（来自 Claude Code compact.ts:122-131）。
 */
export const POST_COMPACT_MAX_FILES_TO_RESTORE = 5
export const POST_COMPACT_TOKEN_BUDGET = 50_000
export const POST_COMPACT_MAX_TOKENS_PER_FILE = 5_000
// Skills can be large (verify=18.7KB, claude-api=20.1KB). Previously re-injected
// unbounded on every compact → 5-10K tok/compact. Per-skill truncation beats
// dropping — instructions at the top of a skill file are usually the critical part.
// Budget sized to hold ~5 skills at the per-skill cap.
export const POST_COMPACT_MAX_TOKENS_PER_SKILL = 5_000
export const POST_COMPACT_SKILLS_TOKEN_BUDGET = 25_000

/**
 * Post-compact 附件重注入配置。
 */
export type PostCompactAttachmentConfig = {
  /** 最多恢复的文件数（默认 5） */
  maxFiles: number
  /** 所有文件附件的总 token 预算（默认 50_000） */
  totalTokenBudget: number
  /** 单个文件的最大 token 数（默认 5_000） */
  maxTokensPerFile: number
  /** 单个 skill 的最大 token 数（默认 5_000） */
  maxTokensPerSkill: number
  /** 所有 skill 附件的总 token 预算（默认 25_000） */
  skillsTokenBudget: number
}

export const DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG: PostCompactAttachmentConfig = {
  maxFiles: POST_COMPACT_MAX_FILES_TO_RESTORE,
  totalTokenBudget: POST_COMPACT_TOKEN_BUDGET,
  maxTokensPerFile: POST_COMPACT_MAX_TOKENS_PER_FILE,
  maxTokensPerSkill: POST_COMPACT_MAX_TOKENS_PER_SKILL,
  skillsTokenBudget: POST_COMPACT_SKILLS_TOKEN_BUDGET,
}

/**
 * 附件类型（来自 Claude Code attachment 系统）。
 *   - 'file': 普通文件附件
 *   - 'skill': Skill 内容附件（单独的 token 预算）
 *   - 'skill_discovery' / 'skill_listing': 压缩前应剥离的 skill 附件
 */
export type AttachmentType = 'file' | 'skill' | 'skill_discovery' | 'skill_listing'

/**
 * 文件附件描述（由调用方提供）。
 */
export type FileAttachment = {
  /** 文件路径或标识 */
  path: string
  /** 文件内容 */
  content: string
  /** 最后修改时间（用于排序，越新越优先） */
  lastModified: Date
  /** 附件类型（默认 'file'） */
  type?: AttachmentType
}

/**
 * 压缩前剥离可重注入的附件（来自 Claude Code stripReinjectedAttachments，compact.ts:211-223）。
 *
 * skill_discovery / skill_listing 类型的附件在压缩后会被重注入，
 * 因此在压缩前应剥离它们，防止浪费摘要器的 token 且防止内容过期。
 */
export function stripReinjectedAttachments(
  messages: NormalizedMessage[],
  isReinjectable?: (msg: NormalizedMessage) => boolean,
): NormalizedMessage[] {
  if (!isReinjectable) return messages
  return messages.filter(m => !isReinjectable(m))
}

/**
 * 将压缩后需要保留上下文的文件和 skill 附件重注入到消息列表末尾。
 *
 * 来自 Claude Code postCompactCleanup()：
 *   - 文件和 skill 使用各自独立的 token 预算
 *   - 文件按最近修改排序
 *   - Skill 按顺序注入，每个截断到 maxTokensPerSkill
 *   - 超过预算时停止
 *
 * @param messages 压缩后的消息列表
 * @param attachments 需要重注入的附件列表
 * @param config 注入配置
 * @returns 注入附件后的消息列表
 */
export function injectPostCompactAttachments(
  messages: NormalizedMessage[],
  attachments: FileAttachment[],
  config: PostCompactAttachmentConfig = DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG,
): NormalizedMessage[] {
  if (attachments.length === 0) return messages

  // 分离文件和 skill 附件
  const fileAttachments = attachments.filter(a => !a.type || a.type === 'file')
  const skillAttachments = attachments.filter(a => a.type === 'skill')

  const blocks: ContentBlock[] = []

  // ── 文件附件（独立预算） ──
  if (fileAttachments.length > 0) {
    const sorted = [...fileAttachments].sort(
      (a, b) => b.lastModified.getTime() - a.lastModified.getTime(),
    )
    const candidates = sorted.slice(0, config.maxFiles)
    let usedTokens = 0

    for (const file of candidates) {
      const content = truncateContent(file.content, config.maxTokensPerFile)
      const actualTokens = roughTokenCount(content)
      if (usedTokens + actualTokens > config.totalTokenBudget) break
      blocks.push({ type: 'text', text: `<file path="${escapeXmlAttr(file.path)}">\n${content}\n</file>` })
      usedTokens += actualTokens
    }
  }

  // ── Skill 附件（独立预算，来自 Claude Code POST_COMPACT_SKILLS_TOKEN_BUDGET） ──
  if (skillAttachments.length > 0) {
    let usedSkillTokens = 0

    for (const skill of skillAttachments) {
      // 每个 skill 截断到 maxTokensPerSkill（来自 Claude Code: "Per-skill truncation at top"）
      const content = truncateContent(skill.content, config.maxTokensPerSkill)
      const actualTokens = roughTokenCount(content)
      if (usedSkillTokens + actualTokens > config.skillsTokenBudget) break
      blocks.push({ type: 'text', text: `<skill name="${escapeXmlAttr(skill.path)}">\n${content}\n</skill>` })
      usedSkillTokens += actualTokens
    }
  }

  if (blocks.length === 0) return messages

  const attachmentMessage: NormalizedMessage = {
    uuid: createUUID(),
    role: 'user',
    content: [
      {
        type: 'text',
        text: '<post-compact-context>\nThe following files and skills are being restored as context after conversation compaction:',
      },
      ...blocks,
      { type: 'text', text: '</post-compact-context>' },
    ],
    timestamp: new Date(),
  }

  return [...messages, attachmentMessage]
}

/** 转义 XML 属性中的特殊字符，防止注入 */
function escapeXmlAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** 将内容截断到指定 token 限制（安全处理 surrogate pair） */
function truncateContent(content: string, maxTokens: number): string {
  const tokens = roughTokenCount(content)
  if (tokens <= maxTokens) return content
  const ratio = maxTokens / tokens
  let end = Math.floor(content.length * ratio)
  // 避免切断 surrogate pair（高代理 0xD800-0xDBFF 后必须跟低代理）
  if (end > 0 && end < content.length) {
    const code = content.charCodeAt(end - 1)
    if (code >= 0xD800 && code <= 0xDBFF) end--
  }
  return content.slice(0, end) + '\n... [truncated]'
}
