/**
 * 从 LLM 原始响应中提取 <summary> 标签内的内容，去掉 <analysis> 草稿部分。
 * 移植自 Claude Code formatCompactSummary()。
 */
export function formatCompactSummary(rawOutput: string): string {
  // 提取 <summary>...</summary> 中的内容
  const summaryMatch = rawOutput.match(/<summary>([\s\S]*?)<\/summary>/)
  if (summaryMatch?.[1]) {
    return summaryMatch[1].trim()
  }

  // 若没有 <summary> 标签，去掉 <analysis> 部分后返回剩余内容
  const withoutAnalysis = rawOutput
    .replace(/<analysis>[\s\S]*?<\/analysis>/g, '')
    .trim()

  return withoutAnalysis || rawOutput.trim()
}

/**
 * 将摘要文本包装为发送给 LLM 的 user 消息内容，明确标注这是上下文背景。
 */
export function wrapSummaryAsContext(summary: string): string {
  return `<context>
The following is a summary of the conversation so far. Use it as context for the rest of our conversation.

${summary}
</context>`
}
