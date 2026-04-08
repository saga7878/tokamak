import { describe, it, expect } from 'vitest'
import { MemoryExtractor } from '../src/memory/memory-extractor.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { BaseLLMAdapter } from '../src/types/adapter.js'

function makeMsg(text: string, role: NormalizedMessage['role'] = 'user'): NormalizedMessage {
  return {
    uuid: `msg-${Math.random().toString(36).slice(2)}`,
    role,
    content: text,
    timestamp: new Date(),
  }
}

function makeMockAdapter(response: string): BaseLLMAdapter {
  return {
    normalizeMessage: () => { throw new Error('not used') },
    denormalizeMessages: () => { throw new Error('not used') },
    getModelConfig: () => { throw new Error('not used') },
    supportsPromptCaching: () => false,
    supportsCacheEditing: () => false,
    countTokens: async () => null,
    generateCompactSummary: async () => response,
    injectCacheBreakpoints: (msgs) => msgs,
  } as unknown as BaseLLMAdapter
}

describe('MemoryExtractor', () => {
  it('extracts memories from LLM response', async () => {
    const extractor = new MemoryExtractor()
    const messages = [
      makeMsg('Always use TypeScript strict mode'),
      makeMsg('Good advice, I will remember that', 'assistant'),
    ]

    const adapter = makeMockAdapter(
      `<memories>
[
  {
    "content": "User prefers TypeScript strict mode",
    "category": "user_preference",
    "importance": 0.8,
    "relatedFiles": ["tsconfig.json"]
  }
]
</memories>`,
    )

    const result = await extractor.extractMemories(messages, adapter)
    expect(result).toHaveLength(1)
    expect(result[0]!.content).toBe('User prefers TypeScript strict mode')
    expect(result[0]!.category).toBe('user_preference')
    expect(result[0]!.importance).toBe(0.8)
    expect(result[0]!.relatedFiles).toEqual(['tsconfig.json'])
  })

  it('returns empty array on parse error', async () => {
    const extractor = new MemoryExtractor()
    const messages = [makeMsg('hello')]

    const adapter = makeMockAdapter('<memories>not valid json</memories>')

    const result = await extractor.extractMemories(messages, adapter)
    expect(result).toEqual([])
  })

  it('returns empty array on empty response', async () => {
    const extractor = new MemoryExtractor()
    const messages = [makeMsg('hello')]

    const adapter = makeMockAdapter('')

    const result = await extractor.extractMemories(messages, adapter)
    expect(result).toEqual([])
  })

  it('returns empty array when no memories tag in response', async () => {
    const extractor = new MemoryExtractor()
    const messages = [makeMsg('hello')]

    const adapter = makeMockAdapter('No useful memories found in this conversation.')

    const result = await extractor.extractMemories(messages, adapter)
    expect(result).toEqual([])
  })

  it('handles multiple extracted memories', async () => {
    const extractor = new MemoryExtractor()
    const messages = [
      makeMsg('Use pnpm not npm. Also we use Vitest for testing.'),
      makeMsg('Noted!', 'assistant'),
    ]

    const adapter = makeMockAdapter(
      `<memories>
[
  { "content": "Project uses pnpm", "category": "workflow", "importance": 0.7 },
  { "content": "Testing with Vitest", "category": "technical_decision", "importance": 0.6 }
]
</memories>`,
    )

    const result = await extractor.extractMemories(messages, adapter)
    expect(result).toHaveLength(2)
    expect(result[0]!.content).toBe('Project uses pnpm')
    expect(result[1]!.content).toBe('Testing with Vitest')
  })
})
