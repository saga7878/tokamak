import { describe, it, expect } from 'vitest'
import { scoreMessageImportance, computeMessagesToKeep } from '../src/compaction/importance-scorer.js'
import type { NormalizedMessage, ContentBlock } from '../src/types/message.js'

function makeMsg(
  uuid: string,
  role: 'user' | 'assistant',
  content: ContentBlock[] | string,
): NormalizedMessage {
  return { uuid, role, content, timestamp: new Date() }
}

describe('scoreMessageImportance', () => {
  it('scores user messages with long text higher on userIntent', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('u1', 'user', 'Please implement the authentication module with OAuth2 support and JWT token validation for the API gateway.'),
      makeMsg('a1', 'assistant', 'Sure, I will implement the auth module.'),
    ]
    const scores = scoreMessageImportance(msgs)
    const userScore = scores.find(s => s.uuid === 'u1')!
    const assistantScore = scores.find(s => s.uuid === 'a1')!
    expect(userScore.dimensions.userIntent).toBe(1.0)
    expect(assistantScore.dimensions.userIntent).toBe(0)
  })

  it('scores short user messages with lower userIntent', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('u1', 'user', 'ok'),
    ]
    const scores = scoreMessageImportance(msgs)
    expect(scores[0]!.dimensions.userIntent).toBe(0.3)
  })

  it('detects code content from function/class keywords', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('a1', 'assistant', 'Here is the code:\n```typescript\nfunction hello() { return "world" }\nexport class Foo {}\n```'),
    ]
    const scores = scoreMessageImportance(msgs)
    const codeScore = scores[0]!.dimensions.codeContent
    expect(codeScore).toBeGreaterThan(0)
  })

  it('detects code content with backticks', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('a1', 'assistant', 'Use `const x = 1` in your code with `import foo`'),
    ]
    const scores = scoreMessageImportance(msgs)
    expect(scores[0]!.dimensions.codeContent).toBeGreaterThan(0)
  })

  it('scores error content', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('a1', 'assistant', 'Error: Module not found\nFAIL tests/foo.test.ts\nstack trace at line 42'),
    ]
    const scores = scoreMessageImportance(msgs)
    expect(scores[0]!.dimensions.errorContent).toBeGreaterThan(0)
  })

  it('scores tool_result blocks', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('u1', 'user', [
        { type: 'tool_result', tool_use_id: 't1', content: 'file contents here' },
      ]),
    ]
    const scores = scoreMessageImportance(msgs)
    expect(scores[0]!.dimensions.toolResults).toBe(0.5)
  })

  it('scores error tool_result blocks higher', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('u1', 'user', [
        { type: 'tool_result', tool_use_id: 't1', content: 'command failed', is_error: true },
      ]),
    ]
    const scores = scoreMessageImportance(msgs)
    expect(scores[0]!.dimensions.toolResults).toBe(0.8)
  })

  it('scores thinking blocks', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('a1', 'assistant', [
        { type: 'thinking', thinking: 'Let me analyze this...' },
        { type: 'text', text: 'Here is my answer.' },
      ]),
    ]
    const scores = scoreMessageImportance(msgs)
    expect(scores[0]!.dimensions.thinkingBlocks).toBe(0.2)
  })

  it('applies recency decay correctly', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('m1', 'user', 'first message with some longer text content for testing purposes here'),
      makeMsg('m2', 'user', 'second message with some longer text content for testing purposes here'),
      makeMsg('m3', 'user', 'third message with some longer text content for testing purposes here'),
    ]
    const scores = scoreMessageImportance(msgs)
    // Most recent message should have highest recency
    expect(scores[2]!.dimensions.recency).toBeGreaterThan(scores[0]!.dimensions.recency)
    expect(scores[2]!.dimensions.recency).toBeGreaterThan(scores[1]!.dimensions.recency)
  })

  it('computes overall score as weighted average', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('u1', 'user', 'Please implement the feature with proper error handling and test coverage for the new module.'),
    ]
    const scores = scoreMessageImportance(msgs)
    expect(scores[0]!.overall).toBeGreaterThan(0)
    expect(scores[0]!.overall).toBeLessThanOrEqual(1)
  })

  it('returns empty array for empty input', () => {
    expect(scoreMessageImportance([])).toEqual([])
  })

  it('supports custom config weights', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('u1', 'user', 'Please implement this feature with full test coverage and documentation updates.'),
    ]
    const defaultScores = scoreMessageImportance(msgs)
    const customScores = scoreMessageImportance(msgs, {
      weights: {
        userIntent: 1.0,
        codeContent: 0,
        toolResults: 0,
        thinkingBlocks: 0,
        errorContent: 0,
        recency: 0,
      },
    })
    // With only userIntent weight, score should differ from default
    expect(customScores[0]!.overall).not.toBeCloseTo(defaultScores[0]!.overall, 5)
  })

  it('assigns action based on thresholds', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('u1', 'user', 'Implement the authentication module with OAuth2 support and JWT token validation for the API gateway service.'),
    ]
    const scores = scoreMessageImportance(msgs)
    // Should have an action field
    expect(['keep', 'summarize', 'drop']).toContain(scores[0]!.action)
  })
})

describe('computeMessagesToKeep', () => {
  it('keeps messages within token budget ordered by importance', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('m1', 'user', 'short'),
      makeMsg('m2', 'user', 'This is a much longer message that should take more tokens to represent.'),
      makeMsg('m3', 'assistant', 'ok'),
    ]
    const scores = scoreMessageImportance(msgs)
    const kept = computeMessagesToKeep(msgs, scores, 100)
    expect(kept.length).toBeGreaterThan(0)
    expect(kept.length).toBeLessThanOrEqual(msgs.length)
  })

  it('returns all messages when budget is large', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('m1', 'user', 'hello'),
      makeMsg('m2', 'assistant', 'hi'),
    ]
    const scores = scoreMessageImportance(msgs)
    const kept = computeMessagesToKeep(msgs, scores, 100000)
    expect(kept.length).toBe(2)
  })

  it('returns empty array for zero budget', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('m1', 'user', 'hello'),
    ]
    const scores = scoreMessageImportance(msgs)
    const kept = computeMessagesToKeep(msgs, scores, 0)
    expect(kept.length).toBe(0)
  })

  it('returns empty array for empty input', () => {
    const kept = computeMessagesToKeep([], [], 1000)
    expect(kept.length).toBe(0)
  })
})
