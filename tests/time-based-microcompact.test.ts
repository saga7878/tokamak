import { describe, it, expect } from 'vitest'
import { runTimeBasedMicrocompact, COMPACTABLE_TOOLS } from '../src/compaction/micro/time-based.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { MicrocompactConfig } from '../src/types/compaction.js'

const config: MicrocompactConfig['timeBased'] = {
  enabled: true,
  gapThresholdMinutes: 60,
  keepRecent: 2,
}

function makeAssistantWithTool(uuid: string, toolId: string, toolName: string, minsAgo: number): NormalizedMessage {
  return {
    uuid,
    role: 'assistant',
    content: [{ type: 'tool_use', id: toolId, name: toolName, input: {} }],
    timestamp: new Date(Date.now() - minsAgo * 60_000),
  }
}

function makeToolResult(uuid: string, toolUseId: string): NormalizedMessage {
  return {
    uuid,
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'big content here' }],
    timestamp: new Date(),
  }
}

describe('runTimeBasedMicrocompact', () => {
  it('does nothing when disabled', () => {
    const messages = [makeAssistantWithTool('1', 'tu1', 'Read', 120), makeToolResult('2', 'tu1')]
    const result = runTimeBasedMicrocompact(messages, { ...config, enabled: false })
    expect(result.compacted).toBe(false)
    expect(result.clearedCount).toBe(0)
  })

  it('does nothing when gap is below threshold', () => {
    const messages = [
      makeAssistantWithTool('1', 'tu1', 'Read', 30), // 30 mins ago < 60 threshold
      makeToolResult('2', 'tu1'),
    ]
    const result = runTimeBasedMicrocompact(messages, config)
    expect(result.compacted).toBe(false)
  })

  it('clears old tool results when gap exceeds threshold', () => {
    // 5 tool calls, keepRecent=2 → 3 should be cleared
    const messages: NormalizedMessage[] = [
      makeAssistantWithTool('a1', 'tu1', 'Read', 120),
      makeToolResult('u1', 'tu1'),
      makeAssistantWithTool('a2', 'tu2', 'Grep', 120),
      makeToolResult('u2', 'tu2'),
      makeAssistantWithTool('a3', 'tu3', 'Glob', 120),
      makeToolResult('u3', 'tu3'),
      makeAssistantWithTool('a4', 'tu4', 'Read', 120),
      makeToolResult('u4', 'tu4'),
      makeAssistantWithTool('a5', 'tu5', 'Bash', 120),
      makeToolResult('u5', 'tu5'),
    ]
    const result = runTimeBasedMicrocompact(messages, config)
    expect(result.compacted).toBe(true)
    expect(result.clearedCount).toBe(3) // 5 total - 2 keepRecent = 3 cleared
  })

  it('keeps recent tool results intact', () => {
    const messages: NormalizedMessage[] = [
      makeAssistantWithTool('a1', 'tu1', 'Read', 120),
      makeToolResult('u1', 'tu1'),
      makeAssistantWithTool('a2', 'tu2', 'Read', 120),
      makeToolResult('u2', 'tu2'),
      makeAssistantWithTool('a3', 'tu3', 'Read', 120),
      makeToolResult('u3', 'tu3'),
    ]
    const result = runTimeBasedMicrocompact(messages, { ...config, keepRecent: 2 })
    expect(result.compacted).toBe(true)
    // Last 2 should be intact, first 1 should be cleared
    const userMsgs = result.messages.filter(m => m.role === 'user')
    const lastTwo = userMsgs.slice(-2)
    for (const msg of lastTwo) {
      const toolResult = (msg.content as Array<{ type: string; content?: string }>)[0]
      expect(toolResult?.content).toBe('big content here')
    }
    // First one should be cleared
    const firstUser = userMsgs[0]
    const firstToolResult = (firstUser?.content as Array<{ type: string; content?: string }>)[0]
    expect(firstToolResult?.content).toBe('[Old tool result content cleared]')
  })

  it('does not clear non-compactable tool results', () => {
    const messages: NormalizedMessage[] = [
      {
        uuid: 'a1',
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'tu1', name: 'CustomTool', input: {} }],
        timestamp: new Date(Date.now() - 120 * 60_000),
      },
      makeToolResult('u1', 'tu1'),
    ]
    const result = runTimeBasedMicrocompact(messages, config)
    expect(result.compacted).toBe(false) // CustomTool not in COMPACTABLE_TOOLS
  })

  it('COMPACTABLE_TOOLS contains expected tool names', () => {
    expect(COMPACTABLE_TOOLS.has('Read')).toBe(true)
    expect(COMPACTABLE_TOOLS.has('Bash')).toBe(true)
    expect(COMPACTABLE_TOOLS.has('Grep')).toBe(true)
    expect(COMPACTABLE_TOOLS.has('Glob')).toBe(true)
    expect(COMPACTABLE_TOOLS.has('Edit')).toBe(true)
    expect(COMPACTABLE_TOOLS.has('Write')).toBe(true)
  })

  it('does nothing when no assistant messages exist', () => {
    const messages = [{ uuid: '1', role: 'user' as const, content: 'hello', timestamp: new Date() }]
    const result = runTimeBasedMicrocompact(messages, config)
    expect(result.compacted).toBe(false)
  })
})
