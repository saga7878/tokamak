import type { MemoryEntry, MemorySearchResult, MemoryStore } from '../types/memory.js'
import { cosineSimilarity } from '../semantic/similarity.js'
import { readFile, writeFile } from 'node:fs/promises'

export class InMemoryStore implements MemoryStore {
  private entries = new Map<string, MemoryEntry>()

  async save(entry: MemoryEntry): Promise<void> {
    this.entries.set(entry.key, entry)
  }

  async search(queryEmbedding: number[], topK: number): Promise<MemorySearchResult[]> {
    const results: MemorySearchResult[] = []

    for (const entry of this.entries.values()) {
      const similarity = cosineSimilarity(queryEmbedding, entry.embedding)
      results.push({ entry, similarity })
    }

    results.sort((a, b) => b.similarity - a.similarity)
    return results.slice(0, topK)
  }

  async get(key: string): Promise<MemoryEntry | null> {
    return this.entries.get(key) ?? null
  }

  async delete(key: string): Promise<void> {
    this.entries.delete(key)
  }

  async clear(): Promise<void> {
    this.entries.clear()
  }

  async count(): Promise<number> {
    return this.entries.size
  }

  async getAll(): Promise<MemoryEntry[]> {
    return Array.from(this.entries.values())
  }
}

type FileStoreFormat = {
  version: 1
  entries: Array<{
    key: string
    content: string
    embedding: number[]
    metadata: MemoryEntry['metadata']
    createdAt: string
    lastAccessedAt: string
    accessCount: number
  }>
}

export class FileStore implements MemoryStore {
  private inner = new InMemoryStore()
  private filePath: string
  private initialized = false

  constructor(filePath: string) {
    this.filePath = filePath
  }

  /** 确保从磁盘加载数据。首次调用时自动执行，也可手动提前调用。 */
  async init(): Promise<void> {
    if (this.initialized) return
    this.initialized = true
    try {
      const raw = await readFile(this.filePath, 'utf-8')
      const data: FileStoreFormat = JSON.parse(raw)
      if (data.version === 1 && Array.isArray(data.entries)) {
        for (const e of data.entries) {
          await this.inner.save({
            key: e.key,
            content: e.content,
            embedding: e.embedding,
            metadata: e.metadata,
            createdAt: new Date(e.createdAt),
            lastAccessedAt: new Date(e.lastAccessedAt),
            accessCount: e.accessCount,
          })
        }
      }
    } catch {
      // File doesn't exist or is invalid — start empty
    }
  }

  private async persist(): Promise<void> {
    const all = await this.inner.getAll()
    const data: FileStoreFormat = {
      version: 1,
      entries: all.map(e => ({
        key: e.key,
        content: e.content,
        embedding: e.embedding,
        metadata: e.metadata,
        createdAt: e.createdAt.toISOString(),
        lastAccessedAt: e.lastAccessedAt.toISOString(),
        accessCount: e.accessCount,
      })),
    }
    await writeFile(this.filePath, JSON.stringify(data, null, 2), 'utf-8')
  }

  async save(entry: MemoryEntry): Promise<void> {
    await this.init()
    await this.inner.save(entry)
    await this.persist()
  }

  async search(queryEmbedding: number[], topK: number): Promise<MemorySearchResult[]> {
    await this.init()
    return this.inner.search(queryEmbedding, topK)
  }

  async get(key: string): Promise<MemoryEntry | null> {
    await this.init()
    return this.inner.get(key)
  }

  async delete(key: string): Promise<void> {
    await this.inner.delete(key)
    await this.persist()
  }

  async clear(): Promise<void> {
    await this.inner.clear()
    await this.persist()
  }

  async count(): Promise<number> {
    return this.inner.count()
  }

  async getAll(): Promise<MemoryEntry[]> {
    return this.inner.getAll()
  }
}
