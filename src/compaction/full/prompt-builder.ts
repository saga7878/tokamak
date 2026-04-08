/**
 * 全量压缩 Prompt 构建器。
 * 移植自 Claude Code services/compact/prompt.ts，保留 9 段结构和双重保护（前缀+后缀）。
 */

/** 禁止 LLM 调用工具的强硬前缀（来自 Claude Code NO_TOOLS_PREAMBLE） */
const NO_TOOLS_PREAMBLE = `CRITICAL: Respond with TEXT ONLY. Do NOT call any tools.

- Do NOT use Read, Bash, Grep, Glob, Edit, Write, or ANY other tool.
- You already have all the context you need in the conversation above.
- Tool calls will be REJECTED and will waste your only turn — you will fail the task.
- Your entire response must be plain text: an <analysis> block followed by a <summary> block.

`

/** 禁止工具调用的提醒后缀 */
const NO_TOOLS_TRAILER = `

REMINDER: Do NOT call any tools. Respond with plain text <analysis> and <summary> blocks only.`

const DETAILED_ANALYSIS_INSTRUCTION = `Before providing your final summary, wrap your analysis in <analysis> tags to organize your thoughts and ensure you've covered all necessary points. In your analysis process:

1. Chronologically analyze each message and section of the conversation. For each section thoroughly identify:
   - The user's explicit requests and intents
   - Your approach to addressing the user's requests
   - Key decisions, technical concepts and code patterns
   - Specific details like:
     - file names
     - full code snippets
     - function signatures
     - file edits
   - Errors that you ran into and how you fixed them
   - Pay special attention to specific user feedback that you received, especially if the user told you to do something differently.
2. Double-check for technical accuracy and completeness, addressing each required element thoroughly.`

/**
 * 9 段压缩摘要模板（来自 Claude Code BASE_COMPACT_PROMPT）。
 * 顺序不可随意调整：越靠前的部分越被 LLM 重视。
 */
const BASE_COMPACT_TEMPLATE = `Your task is to create a detailed summary of the conversation so far, paying close attention to the user's explicit requests and your previous actions.
This summary should be thorough in capturing technical details, code patterns, and architectural decisions that would be essential for continuing development work without losing context.

${DETAILED_ANALYSIS_INSTRUCTION}

Your summary should include the following sections:

1. Primary Request and Intent: Capture all of the user's explicit requests and intents in detail
2. Key Technical Concepts: List all important technical concepts, technologies, and frameworks discussed.
3. Files and Code Sections: Enumerate specific files and code sections examined, modified, or created. Pay special attention to the most recent messages and include full code snippets where applicable and include a summary of why this file read or edit is important.
4. Errors and fixes: List all errors that you ran into, and how you fixed them. Pay special attention to specific user feedback that you received, especially if the user told you to do something differently.
5. Problem Solving: Document problems solved and any ongoing troubleshooting efforts.
6. All user messages: List ALL user messages that are not tool results. These are critical for understanding the users' feedback and changing intent.
7. Pending Tasks: Outline any pending tasks that you have explicitly been asked to work on.
8. Current Work: Describe in detail precisely what was being worked on immediately before this summary request, paying special attention to the most recent messages from both user and assistant. Include file names and code snippets where applicable.
9. Optional Next Step: List the next step that you will take that is related to the most recent work you were doing. IMPORTANT: ensure that this step is DIRECTLY in line with the user's most recent explicit requests, and the task you were working on immediately before this summary request. If your last task was concluded, then only list next steps if they are explicitly in line with the users request. Do not start on tangential requests or really old requests that were already completed without confirming with the user first.
                       If there is a next step, include direct quotes from the most recent conversation showing exactly what task you were working on and where you left off. This should be verbatim to ensure there's no drift in task interpretation.

Here's an example of how your output should be structured:

<example>
<analysis>
[Your thought process, ensuring all points are covered thoroughly and accurately]
</analysis>

<summary>
1. Primary Request and Intent:
   [Detailed description]

2. Key Technical Concepts:
   - [Concept 1]
   - [Concept 2]
   - [...]

3. Files and Code Sections:
   - [File Name 1]
      - [Summary of why this file is important]
      - [Summary of the changes made to this file, if any]
      - [Important Code Snippet]
   - [File Name 2]
      - [Important Code Snippet]
   - [...]

4. Errors and fixes:
    - [Detailed description of error 1]:
      - [How you fixed the error]
      - [User feedback on the error if any]
    - [...]

5. Problem Solving:
   [Description of solved problems and ongoing troubleshooting]

6. All user messages:
    - [Detailed non tool use user message]
    - [...]

7. Pending Tasks:
   - [Task 1]
   - [Task 2]
   - [...]

8. Current Work:
   [Precise description of current work]

9. Optional Next Step:
   [Optional Next step to take]

</summary>
</example>

Please provide your summary based on the conversation so far, following this structure and ensuring precision and thoroughness in your response.

There may be additional summarization instructions provided in the included context. If so, remember to follow these instructions when creating the above summary. Examples of instructions include:
<example>
## Compact Instructions
When summarizing the conversation focus on typescript code changes and also remember the mistakes you made and how you fixed them.
</example>

<example>
# Summary instructions
When you are using compact - please focus on test output and code changes. Include file reads verbatim.
</example>`

const PARTIAL_ANALYSIS_INSTRUCTION = `Before providing your final summary, wrap your analysis in <analysis> tags to organize your thoughts and ensure you've covered all necessary points. In your analysis process:

1. Focus ONLY on the messages being summarized (not the preserved messages). For each section thoroughly identify:
   - The user's explicit requests and intents within this segment
   - Your approach to addressing the user's requests
   - Key decisions, technical concepts and code patterns
   - Specific details like:
     - file names
     - full code snippets
     - function signatures
     - file edits
   - Errors that you ran into and how you fixed them
   - Pay special attention to specific user feedback that you received
2. Double-check for technical accuracy and completeness, addressing each required element thoroughly.`

const PARTIAL_COMPACT_TEMPLATE = `Your task is to create a detailed summary of the RECENT portion of the conversation — the messages that follow earlier retained context. The earlier messages are being kept intact and do NOT need to be summarized. Focus your summary on what was discussed, learned, and accomplished in the recent messages only.
This summary should be thorough in capturing technical details, code patterns, and architectural decisions that would be essential for continuing development work without losing context.

${PARTIAL_ANALYSIS_INSTRUCTION}

Your summary should include the following sections:

1. Primary Request and Intent: Capture all of the user's explicit requests and intents in the specified portion
2. Key Technical Concepts: List all important technical concepts, technologies, and frameworks discussed.
3. Files and Code Sections: Enumerate specific files and code sections examined, modified, or created. Include full code snippets where applicable.
4. Errors and fixes: List all errors encountered and how they were fixed.
5. Problem Solving: Document problems solved and any ongoing troubleshooting efforts.
6. All user messages: List ALL user messages that are not tool results in the specified portion.
7. Pending Tasks: Outline any pending tasks explicitly asked for within this portion.
8. Current Work: Describe what was being worked on at the end of the specified portion.
9. Optional Next Step: List the next step related to the most recent work in this portion.

Please provide your summary based on the recent portion of conversation, following this structure and ensuring precision and thoroughness in your response.

There may be additional summarization instructions provided in the included context. If so, remember to follow these instructions when creating the above summary. Examples of instructions include:
<example>
## Compact Instructions
When summarizing the conversation focus on typescript code changes and also remember the mistakes you made and how you fixed them.
</example>

<example>
# Summary instructions
When you are using compact - please focus on test output and code changes. Include file reads verbatim.
</example>`

/**
 * 构建最终的压缩 prompt。
 * @param customInstructions 用户自定义的额外指令（追加在主 prompt 之后）
 */
export function buildCompactPrompt(customInstructions?: string): string {
  let prompt = NO_TOOLS_PREAMBLE + BASE_COMPACT_TEMPLATE
  if (customInstructions?.trim()) {
    prompt += `\n\nAdditional Instructions:\n${customInstructions.trim()}`
  }
  prompt += NO_TOOLS_TRAILER
  return prompt
}

/**
 * 构建部分压缩的 prompt（来自 Claude Code DETAILED_ANALYSIS_INSTRUCTION_PARTIAL）。
 * 与全量压缩的区别在于：只关注被压缩的消息段，不关注被保留的消息。
 */
/**
 * 构建语义去重注释，追加到自定义指令中，引导 LLM 对冗余消息进行更积极的压缩。
 */
export function buildDedupAnnotation(
  dedupScores: Array<{ uuid: string; score: number; isRedundant: boolean; maxSimilarity: number }>,
  messages: Array<{ uuid: string }>,
): string {
  const redundant = dedupScores.filter(s => s.isRedundant)
  if (redundant.length === 0) return ''

  const lines = redundant.map(s => {
    const idx = messages.findIndex(m => m.uuid === s.uuid)
    return `- Message at position ${idx + 1} (similarity: ${s.maxSimilarity.toFixed(2)})`
  })

  return `\n## Semantic Dedup Guidance\nThe following message positions contain content that is semantically similar to other messages. You may summarize these more aggressively:\n${lines.join('\n')}\nFocus your detailed retention on the remaining unique messages.\n`
}

export function buildPartialCompactPrompt(customInstructions?: string): string {
  let prompt = NO_TOOLS_PREAMBLE + PARTIAL_COMPACT_TEMPLATE
  if (customInstructions?.trim()) {
    prompt += `\n\nAdditional Instructions:\n${customInstructions.trim()}`
  }
  prompt += NO_TOOLS_TRAILER
  return prompt
}

export function buildIncrementalCompactPrompt(
  previousSummary: string,
  customInstructions?: string,
): string {
  const template = `${NO_TOOLS_PREAMBLE}You are updating an existing conversation summary with new information.

<previous-summary>
${previousSummary}
</previous-summary>

The messages above represent NEW conversation that occurred AFTER the previous summary was created.

Your task:
1. Merge the new information into the existing summary
2. Preserve ALL critical details from the previous summary unless explicitly contradicted
3. Add new technical details, decisions, file changes, and user requests
4. Maintain the same 9-section structure as the original summary
5. Keep the updated summary comprehensive but concise

${BASE_COMPACT_TEMPLATE}${customInstructions ? '\n\nAdditional instructions:\n' + customInstructions : ''}${NO_TOOLS_TRAILER}`

  return template
}
