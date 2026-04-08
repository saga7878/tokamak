import type { NormalizedMessage } from '../types/message.js'
import type { CrossSessionMemoryConfig, MemoryStore } from '../types/memory.js'
import type { BaseLLMAdapter } from '../types/adapter.js'
import { roughTokenCount } from '../token/estimator.js'
import { createUUID } from '../utils/message-helpers.js'

export class MemoryRetriever {
  async retrieveRelevant(
    currentContext: string,
    store: MemoryStore,
    config: Pick<CrossSessionMemoryConfig, 'relevanceThreshold' | 'maxRetrievedPerQuery' | 'memoryTokenBudget'>,
    adapter: BaseLLMAdapter,
  ): Promise<NormalizedMessage[]> {
    // If adapter has no embedText, return empty
    if (typeof adapter.embedText !== 'function') {
      return []
    }

    // Get embedding for current context
    const queryVector = await adapter.embedText(currentContext)
    if (queryVector === null || queryVector === undefined) {
      return []
    }

    // Search for relevant memories
    const results = await store.search(queryVector, config.maxRetrievedPerQuery)

    // Filter by relevance threshold
    const relevant = results.filter(r => r.similarity >= config.relevanceThreshold)

    if (relevant.length === 0) {
      return []
    }

    // Build memory text within token budget
    const memoryParts: string[] = []
    let totalTokens = 0

    for (const result of relevant) {
      const entryText = `- [${result.entry.metadata.category}] ${result.entry.content}`
      const entryTokens = roughTokenCount(entryText)

      if (totalTokens + entryTokens > config.memoryTokenBudget) {
        break
      }

      memoryParts.push(entryText)
      totalTokens += entryTokens

      // Update access metadata
      const updated = {
        ...result.entry,
        lastAccessedAt: new Date(),
        accessCount: result.entry.accessCount + 1,
      }
      await store.save(updated)
    }

    if (memoryParts.length === 0) {
      return []
    }

    const memoryText = `<cross-session-memory>\nThe following insights were remembered from previous sessions:\n${memoryParts.join('\n')}\n</cross-session-memory>`

    const message: NormalizedMessage = {
      uuid: createUUID(),
      role: 'user',
      content: memoryText,
      timestamp: new Date(),
    }

    return [message]
  }
}
