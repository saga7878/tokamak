import type { NormalizedMessage } from '../types/message.js'
import type { MemoryCategory } from '../types/memory.js'
import type { BaseLLMAdapter } from '../types/adapter.js'
import { extractText } from '../utils/message-helpers.js'

export type ExtractedMemory = {
  content: string
  category: MemoryCategory
  importance: number
  relatedFiles?: string[]
}

const EXTRACTION_PROMPT = `Analyze the following conversation and extract cross-session-worthy insights that would be valuable to remember in future sessions. Focus on:
- User preferences and coding style
- Technical decisions and rationale
- Error fixes and solutions
- Architecture patterns
- Workflow preferences
- Code patterns and conventions

Return your findings as a JSON array inside <memories> tags. Each memory should have:
- "content": a concise description of the insight
- "category": one of "user_preference", "technical_decision", "error_fix", "architecture", "workflow", "code_pattern", "general"
- "importance": a number from 0 to 1 indicating how important this is to remember
- "relatedFiles": optional array of file paths related to this memory

Example:
<memories>
[
  { "content": "User prefers functional style over OOP", "category": "user_preference", "importance": 0.8 },
  { "content": "Project uses Vitest for testing", "category": "technical_decision", "importance": 0.7, "relatedFiles": ["vitest.config.ts"] }
]
</memories>

If there are no cross-session-worthy insights, return an empty array: <memories>[]</memories>`

export class MemoryExtractor {
  async extractMemories(
    messages: NormalizedMessage[],
    adapter: BaseLLMAdapter,
  ): Promise<ExtractedMemory[]> {
    try {
      const response = await adapter.generateCompactSummary(
        messages,
        EXTRACTION_PROMPT,
        { maxOutputTokens: 2000 },
      )

      if (!response) return []

      return this.parseResponse(response)
    } catch {
      return []
    }
  }

  private parseResponse(response: string): ExtractedMemory[] {
    const match = /<memories>([\s\S]*?)<\/memories>/.exec(response)
    if (!match?.[1]) return []

    try {
      const parsed: unknown = JSON.parse(match[1])
      if (!Array.isArray(parsed)) return []

      return parsed.filter(
        (item): item is ExtractedMemory =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as Record<string, unknown>).content === 'string' &&
          typeof (item as Record<string, unknown>).category === 'string' &&
          typeof (item as Record<string, unknown>).importance === 'number',
      )
    } catch {
      return []
    }
  }
}
