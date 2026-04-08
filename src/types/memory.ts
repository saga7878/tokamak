export type MemoryCategory =
  | 'user_preference'
  | 'technical_decision'
  | 'error_fix'
  | 'architecture'
  | 'workflow'
  | 'code_pattern'
  | 'general'

export type MemoryMetadata = {
  sessionKey: string
  category: MemoryCategory
  importance: number  // 0-1
  relatedFiles?: string[] | undefined
  relatedTechnologies?: string[] | undefined
}

export type MemoryEntry = {
  key: string
  content: string
  embedding: number[]
  metadata: MemoryMetadata
  createdAt: Date
  lastAccessedAt: Date
  accessCount: number
}

export type MemorySearchResult = {
  entry: MemoryEntry
  similarity: number
}

export type CrossSessionMemoryConfig = {
  enabled: boolean  // toggle switch
  store: MemoryStore
  maxMemories: number        // default 500
  relevanceThreshold: number // default 0.7
  maxRetrievedPerQuery: number // default 5
  memoryTokenBudget: number    // default 3000
}

export const DEFAULT_CROSS_SESSION_MEMORY_CONFIG: Omit<CrossSessionMemoryConfig, 'store'> = {
  enabled: false,
  maxMemories: 500,
  relevanceThreshold: 0.7,
  maxRetrievedPerQuery: 5,
  memoryTokenBudget: 3_000,
}

// Forward declaration for the interface
export interface MemoryStore {
  save(entry: MemoryEntry): Promise<void>
  search(queryEmbedding: number[], topK: number): Promise<MemorySearchResult[]>
  get(key: string): Promise<MemoryEntry | null>
  delete(key: string): Promise<void>
  clear(): Promise<void>
  count(): Promise<number>
  getAll(): Promise<MemoryEntry[]>
}
