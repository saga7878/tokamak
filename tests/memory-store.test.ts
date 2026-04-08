import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { InMemoryStore, FileStore } from '../src/memory/memory-store.js'
import type { MemoryEntry } from '../src/types/memory.js'
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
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

describe('InMemoryStore', () => {
  let store: InMemoryStore

  beforeEach(() => {
    store = new InMemoryStore()
  })

  it('save and get an entry', async () => {
    const entry = makeEntry({ key: 'k1' })
    await store.save(entry)
    const result = await store.get('k1')
    expect(result).toEqual(entry)
  })

  it('get returns null for missing key', async () => {
    const result = await store.get('nonexistent')
    expect(result).toBeNull()
  })

  it('delete removes an entry', async () => {
    const entry = makeEntry({ key: 'k2' })
    await store.save(entry)
    await store.delete('k2')
    const result = await store.get('k2')
    expect(result).toBeNull()
  })

  it('clear removes all entries', async () => {
    await store.save(makeEntry({ key: 'a' }))
    await store.save(makeEntry({ key: 'b' }))
    expect(await store.count()).toBe(2)
    await store.clear()
    expect(await store.count()).toBe(0)
  })

  it('count returns number of entries', async () => {
    expect(await store.count()).toBe(0)
    await store.save(makeEntry({ key: 'x' }))
    expect(await store.count()).toBe(1)
    await store.save(makeEntry({ key: 'y' }))
    expect(await store.count()).toBe(2)
  })

  it('getAll returns all entries', async () => {
    const e1 = makeEntry({ key: 'a' })
    const e2 = makeEntry({ key: 'b' })
    await store.save(e1)
    await store.save(e2)
    const all = await store.getAll()
    expect(all).toHaveLength(2)
    expect(all.map(e => e.key).sort()).toEqual(['a', 'b'])
  })

  describe('search', () => {
    it('returns correct top-K sorted by similarity', async () => {
      // Embeddings: entry1 is very similar to query, entry2 is orthogonal, entry3 is somewhat similar
      const queryEmbedding = [1, 0, 0]
      await store.save(makeEntry({ key: 'close', embedding: [0.9, 0.1, 0] }))
      await store.save(makeEntry({ key: 'orthogonal', embedding: [0, 1, 0] }))
      await store.save(makeEntry({ key: 'mid', embedding: [0.5, 0.5, 0] }))

      const results = await store.search(queryEmbedding, 2)
      expect(results).toHaveLength(2)
      // First should be closest (highest similarity)
      expect(results[0]!.entry.key).toBe('close')
      expect(results[1]!.entry.key).toBe('mid')
      // Similarity scores should be descending
      expect(results[0]!.similarity).toBeGreaterThan(results[1]!.similarity)
    })

    it('handles empty store', async () => {
      const results = await store.search([1, 0, 0], 5)
      expect(results).toEqual([])
    })

    it('returns all entries when topK exceeds count', async () => {
      await store.save(makeEntry({ key: 'a', embedding: [1, 0] }))
      await store.save(makeEntry({ key: 'b', embedding: [0, 1] }))
      const results = await store.search([1, 0], 10)
      expect(results).toHaveLength(2)
    })
  })
})

describe('FileStore', () => {
  let filePath: string

  beforeEach(() => {
    filePath = join(tmpdir(), `memory-test-${randomUUID()}.json`)
  })

  afterEach(async () => {
    try {
      await unlink(filePath)
    } catch {
      // file may not exist
    }
  })

  it('handles missing file gracefully (starts empty)', async () => {
    const store = new FileStore(filePath)
    await store.init()
    expect(await store.count()).toBe(0)
  })

  it('write and re-read persistence', async () => {
    // Write entries with first store instance
    const store1 = new FileStore(filePath)
    await store1.init()
    const entry = makeEntry({ key: 'persist-key', content: 'persistent memory' })
    await store1.save(entry)
    expect(await store1.count()).toBe(1)

    // Create a new store instance that reads the same file
    const store2 = new FileStore(filePath)
    await store2.init()
    expect(await store2.count()).toBe(1)
    const loaded = await store2.get('persist-key')
    expect(loaded).not.toBeNull()
    expect(loaded!.content).toBe('persistent memory')
    expect(loaded!.createdAt).toBeInstanceOf(Date)
    expect(loaded!.lastAccessedAt).toBeInstanceOf(Date)
  })

  it('delete persists to file', async () => {
    const store1 = new FileStore(filePath)
    await store1.init()
    await store1.save(makeEntry({ key: 'del-key' }))
    await store1.delete('del-key')

    const store2 = new FileStore(filePath)
    await store2.init()
    expect(await store2.get('del-key')).toBeNull()
  })

  it('search works after loading from file', async () => {
    const store1 = new FileStore(filePath)
    await store1.init()
    await store1.save(makeEntry({ key: 'a', embedding: [1, 0, 0] }))
    await store1.save(makeEntry({ key: 'b', embedding: [0, 1, 0] }))

    const store2 = new FileStore(filePath)
    await store2.init()
    const results = await store2.search([1, 0, 0], 1)
    expect(results).toHaveLength(1)
    expect(results[0]!.entry.key).toBe('a')
  })
})
