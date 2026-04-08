import { describe, it, expect, beforeEach } from 'vitest'
import { MemoryRetriever } from '../src/memory/memory-retriever.js'
import { InMemoryStore } from '../src/memory/memory-store.js'
import type { MemoryEntry, CrossSessionMemoryConfig } from '../src/types/memory.js'
import type { BaseLLMAdapter } from '../src/types/adapter.js'
import { randomUUID } from 'node:crypto'

function makeEntry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return {
    key: overrides.key ?? randomUUID(),
    content: overrides.content ?? 'test memory content',
    embedding: overrides.embedding ?? [1, 0, 0],
    metadata: overrides.metadata ?? {
      sessionKey: 'session-1',
      category: 'general',
      importance: 0.5,
    },
    createdAt: overrides.createdAt ?? new Date(),
    lastAccessedAt: overrides.lastAccessedAt ?? new Date(),
    accessCount: overrides.accessCount ?? 0,
  }
}

function makeMockAdapter(embedding: number[] | null): BaseLLMAdapter {
  const base = {
    normalizeMessage: () => { throw new Error('not used') },
    denormalizeMessages: () => { throw new Error('not used') },
    getModelConfig: () => { throw new Error('not used') },
    supportsPromptCaching: () => false,
    supportsCacheEditing: () => false,
    countTokens: async () => null,
    generateCompactSummary: async () => '',
    injectCacheBreakpoints: (msgs: unknown) => msgs,
  } as unknown as BaseLLMAdapter

  if (embedding !== undefined) {
    base.embedText = async () => embedding
  }

  return base
}

function makeMockAdapterWithoutEmbed(): BaseLLMAdapter {
  return {
    normalizeMessage: () => { throw new Error('not used') },
    denormalizeMessages: () => { throw new Error('not used') },
    getModelConfig: () => { throw new Error('not used') },
    supportsPromptCaching: () => false,
    supportsCacheEditing: () => false,
    countTokens: async () => null,
    generateCompactSummary: async () => '',
    injectCacheBreakpoints: (msgs: unknown) => msgs,
  } as unknown as BaseLLMAdapter
}

const defaultConfig: Pick<CrossSessionMemoryConfig, 'relevanceThreshold' | 'maxRetrievedPerQuery' | 'memoryTokenBudget'> = {
  relevanceThreshold: 0.7,
  maxRetrievedPerQuery: 5,
  memoryTokenBudget: 3000,
}

describe('MemoryRetriever', () => {
  let retriever: MemoryRetriever
  let store: InMemoryStore

  beforeEach(() => {
    retriever = new MemoryRetriever()
    store = new InMemoryStore()
  })

  it('returns empty when adapter has no embedText', async () => {
    const adapter = makeMockAdapterWithoutEmbed()
    const result = await retriever.retrieveRelevant('test query', store, defaultConfig, adapter)
    expect(result).toEqual([])
  })

  it('returns empty when embedText returns null', async () => {
    const adapter = makeMockAdapter(null)
    const result = await retriever.retrieveRelevant('test query', store, defaultConfig, adapter)
    expect(result).toEqual([])
  })

  it('returns memory message when matches found', async () => {
    // Store has an entry with embedding [1, 0, 0]
    await store.save(makeEntry({
      key: 'mem1',
      content: 'User prefers TypeScript',
      embedding: [1, 0, 0],
    }))

    // Query embedding is very similar: [0.9, 0.1, 0]
    // cosineSimilarity([0.9, 0.1, 0], [1, 0, 0]) ≈ 0.994 > 0.7 threshold
    const adapter = makeMockAdapter([0.9, 0.1, 0])

    const result = await retriever.retrieveRelevant('TypeScript question', store, defaultConfig, adapter)
    expect(result).toHaveLength(1)
    expect(result[0]!.role).toBe('user')
    const content = typeof result[0]!.content === 'string' ? result[0]!.content : ''
    expect(content).toContain('<cross-session-memory>')
    expect(content).toContain('User prefers TypeScript')
    expect(content).toContain('</cross-session-memory>')
  })

  it('filters by relevanceThreshold', async () => {
    // Entry with low similarity to query
    await store.save(makeEntry({
      key: 'far',
      content: 'Unrelated memory',
      embedding: [0, 1, 0], // orthogonal to query
    }))

    // Query embedding [1, 0, 0] -> cosine with [0, 1, 0] = 0, which is < 0.7
    const adapter = makeMockAdapter([1, 0, 0])

    const result = await retriever.retrieveRelevant('query', store, defaultConfig, adapter)
    expect(result).toEqual([])
  })

  it('respects memoryTokenBudget', async () => {
    // Add several entries that together exceed the budget
    const longContent = 'x'.repeat(20_000) // ~5000 tokens at 4 chars/token
    await store.save(makeEntry({
      key: 'long1',
      content: longContent,
      embedding: [1, 0, 0],
    }))
    await store.save(makeEntry({
      key: 'long2',
      content: longContent,
      embedding: [0.99, 0.01, 0],
    }))

    const adapter = makeMockAdapter([1, 0, 0])

    // Budget is 3000 tokens, each entry is ~5000 tokens
    const result = await retriever.retrieveRelevant('query', store, {
      ...defaultConfig,
      memoryTokenBudget: 3000,
    }, adapter)

    // Should return a message, but the combined content should be limited
    if (result.length > 0) {
      const content = typeof result[0]!.content === 'string' ? result[0]!.content : ''
      // The content should not contain both full long contents
      // At most one should fit within budget
      expect(content.length).toBeLessThan(longContent.length * 2)
    }
  })

  it('updates accessCount on retrieved entries', async () => {
    const entry = makeEntry({
      key: 'accessed',
      content: 'Some memory',
      embedding: [1, 0, 0],
      accessCount: 0,
    })
    await store.save(entry)

    const adapter = makeMockAdapter([1, 0, 0])
    await retriever.retrieveRelevant('query', store, defaultConfig, adapter)

    const updated = await store.get('accessed')
    expect(updated).not.toBeNull()
    expect(updated!.accessCount).toBe(1)
  })

  it('returns empty array when store is empty', async () => {
    const adapter = makeMockAdapter([1, 0, 0])
    const result = await retriever.retrieveRelevant('query', store, defaultConfig, adapter)
    expect(result).toEqual([])
  })
})
