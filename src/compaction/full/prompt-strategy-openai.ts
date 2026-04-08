/**
 * OpenAI 压缩 prompt 策略 — Claude 9 段压缩模板的 Markdown 结构化变体，
 * 基于 OpenAI prompt 工程指南进行验证
 * （https://developers.openai.com/api/docs/guides/prompt-engineering）。
 *
 * 与 claudeCompactPromptStrategy 的主要区别：
 *   1. 指令框架采用 Markdown 标题（`# Task`、`# Required Sections`、……）
 *      而非平铺散文。
 *   2. 前言经过精简 — 不含 Claude Code 工具名称（Read/Bash/Grep/……）。
 *   3. 无 NO_TOOLS_TRAILER — OpenAIAdapter.generateCompactSummary 不传递
 *      `tools` 字段，按 OpenAI 文档，这会让 tool_choice 默认为 'none'。
 *
 * 与 Claude 策略保持一致的部分：
 *   - `<analysis>` / `<summary>` XML 标签作为输出分隔符（OpenAI 官方支持
 *     XML 标签用于内容定界）
 *   - 9 段输出契约（包括标题大小写：`Errors and fixes` / `All user messages` 的
 *     小写异常是刻意从 Claude 抄过来的，让两种策略产出的摘要可以直接逐段对比，
 *     不是笔误；未来若要规范化大小写，需要在两种策略里同步修改。）
 *   - 示例输出块
 *
 * 参见 docs/superpowers/specs/2026-04-08-compact-prompt-strategy-design.md §3.2。
 */

import type {
  CompactPromptStrategy,
  CompactPromptOptions,
  IncrementalCompactPromptOptions,
} from '../../types/compaction.js'

const OPENAI_PREAMBLE = `Respond with plain text only. Your response must be an <analysis> block followed by a <summary> block — nothing else.

`

const REQUIRED_SECTIONS_BODY = `Your <summary> block must contain these nine sections in order:

1. Primary Request and Intent: Capture all of the user's explicit requests and intents in detail.
2. Key Technical Concepts: List all important technical concepts, technologies, and frameworks discussed.
3. Files and Code Sections: Enumerate specific files and code sections examined, modified, or created. Include full code snippets where applicable and a summary of why each file read or edit is important.
4. Errors and fixes: List all errors encountered and how they were fixed. Pay special attention to user feedback, especially corrections.
5. Problem Solving: Document problems solved and any ongoing troubleshooting.
6. All user messages: List ALL user messages that are not tool results. These are critical for understanding feedback and changing intent.
7. Pending Tasks: Outline any pending tasks explicitly requested.
8. Current Work: Describe precisely what was being worked on immediately before this summary request, with file names and code snippets where applicable.
9. Optional Next Step: List the next step related to the most recent work. If there is a next step, include direct quotes from the most recent conversation showing exactly what task you were working on and where you left off.`

const EXAMPLE_OUTPUT_BODY = `<analysis>
[Your chronological thought process, covering every required element thoroughly]
</analysis>

<summary>
1. Primary Request and Intent:
   [Detailed description]

2. Key Technical Concepts:
   - [Concept 1]
   - [Concept 2]

3. Files and Code Sections:
   - [File Name 1]
     - [Why this file is important]
     - [Changes made, if any]
     - [Important code snippet]

4. Errors and fixes:
   - [Error 1]: [How fixed] / [User feedback if any]

5. Problem Solving:
   [Description]

6. All user messages:
   - [Message 1]

7. Pending Tasks:
   - [Task 1]

8. Current Work:
   [Precise description]

9. Optional Next Step:
   [Next step with direct quote]
</summary>`

/**
 * 构造分析过程指令块。full 和 partial 的正文 96% 重叠，三处差异：
 *   1. 开头句："Chronologically analyze each message..." vs "Focus ONLY on the messages in this recent segment..."
 *   2. 第一条 bullet 末尾附加 "within this segment" 修饰（仅 partial）
 *   3. 最后一条 bullet 末尾附加 "within this segment"（仅 partial）
 *
 * 用参数化函数合并，避免未来修改时两份拷贝漂移。
 */
function buildAnalysisBody(scope: 'full' | 'partial'): string {
  const lead =
    scope === 'full'
      ? 'Chronologically analyze each message and section of the conversation. For each section, identify:'
      : 'Focus ONLY on the messages in this recent segment (not any preserved earlier context). Identify:'

  const scopeQualifier = scope === 'partial' ? ' within this segment' : ''
  const userFeedbackClause =
    scope === 'full' ? 'User feedback, especially corrections' : 'User feedback within this segment'

  return `Before your final summary, wrap your thinking in <analysis> tags. ${lead}

- The user's explicit requests and intents${scopeQualifier}
- Your approach to addressing them
- Key decisions, technical concepts, and code patterns
- Specific details: file names, full code snippets, function signatures, file edits
- Errors encountered and how they were fixed
- ${userFeedbackClause}

Double-check for technical accuracy and completeness.`
}

const FULL_ANALYSIS_BODY = buildAnalysisBody('full')
const PARTIAL_ANALYSIS_BODY = buildAnalysisBody('partial')

function buildAdditionalInstructions(opts: CompactPromptOptions): string {
  const parts: string[] = []
  if (opts.customInstructions?.trim()) parts.push(opts.customInstructions.trim())
  if (opts.dedupAnnotation?.trim()) parts.push(opts.dedupAnnotation.trim())
  if (parts.length === 0) return ''
  return `\n\n# Additional Instructions\n\n${parts.join('\n\n')}`
}

function buildFullPrompt(opts: CompactPromptOptions): string {
  return (
    OPENAI_PREAMBLE +
    `# Task\n\nCreate a detailed summary of the conversation so far, paying close attention to the user's explicit requests and your previous actions. The summary should be thorough in capturing technical details, code patterns, and architectural decisions that would be essential for continuing development work without losing context.\n\n` +
    `# Analysis Process\n\n${FULL_ANALYSIS_BODY}\n\n` +
    `# Required Sections\n\n${REQUIRED_SECTIONS_BODY}\n\n` +
    `# Example Output\n\n${EXAMPLE_OUTPUT_BODY}` +
    buildAdditionalInstructions(opts)
  )
}

function buildPartialPrompt(opts: CompactPromptOptions): string {
  return (
    OPENAI_PREAMBLE +
    `# Task\n\nCreate a detailed summary of the RECENT portion of the conversation — the messages that follow earlier retained context. The earlier messages are being kept intact and do NOT need to be summarized. Focus your summary on this recent segment only.\n\n` +
    `# Analysis Process\n\n${PARTIAL_ANALYSIS_BODY}\n\n` +
    `# Required Sections\n\n${REQUIRED_SECTIONS_BODY}\n\n` +
    `# Example Output\n\n${EXAMPLE_OUTPUT_BODY}` +
    buildAdditionalInstructions(opts)
  )
}

function buildIncrementalPrompt(opts: IncrementalCompactPromptOptions): string {
  return (
    OPENAI_PREAMBLE +
    `# Task\n\nYou are updating an existing conversation summary with new information. The messages above the previous summary represent NEW conversation that occurred AFTER the previous summary was created.\n\nMerge the new information into the existing summary. Preserve ALL critical details from the previous summary unless explicitly contradicted. Add new technical details, decisions, file changes, and user requests. Maintain the same nine-section structure.\n\n` +
    `<previous-summary>\n${opts.previousSummary}\n</previous-summary>\n\n` +
    `# Analysis Process\n\n${FULL_ANALYSIS_BODY}\n\n` +
    `# Required Sections\n\n${REQUIRED_SECTIONS_BODY}\n\n` +
    `# Example Output\n\n${EXAMPLE_OUTPUT_BODY}` +
    buildAdditionalInstructions(opts)
  )
}

export const openaiCompactPromptStrategy: CompactPromptStrategy = Object.freeze({
  name: 'openai',
  buildFull: buildFullPrompt,
  buildPartial: buildPartialPrompt,
  buildIncremental: buildIncrementalPrompt,
})
