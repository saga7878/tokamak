import { describe, it, expect } from 'vitest'
import {
  COMPACTABLE_TOOLS,
  collectCompactableToolIds,
  partitionToolIds,
  clearToolResults,
} from '../src/compaction/micro/shared.js'
import type { NormalizedMessage } from '../src/types/message.js'
import { CLEARED_TOOL_RESULT_MARKER } from '../src/utils/message-helpers.js'

function makeAssistantWithTool(uuid: string, toolId: string, toolName: string): NormalizedMessage {
  return {
    uuid,
    role: 'assistant',
    content: [{ type: 'tool_use', id: toolId, name: toolName, input: {} }],
    timestamp: new Date(),
  }
}

function makeToolResult(uuid: string, toolUseId: string, content = 'big content here'): NormalizedMessage {
  return {
    uuid,
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: toolUseId, content }],
    timestamp: new Date(),
  }
}

describe('COMPACTABLE_TOOLS', () => {
  it('contains all expected tool names', () => {
    const expected = [
      'Read', 'Bash', 'Grep', 'Glob', 'WebSearch', 'WebFetch',
      'Edit', 'Write', 'str_replace_editor', 'str_replace_based_edit_tool',
    ]
    for (const name of expected) {
      expect(COMPACTABLE_TOOLS.has(name)).toBe(true)
    }
    expect(COMPACTABLE_TOOLS.size).toBe(expected.length)
  })

  it('does not contain non-compactable tools', () => {
    expect(COMPACTABLE_TOOLS.has('CustomTool')).toBe(false)
    expect(COMPACTABLE_TOOLS.has('')).toBe(false)
  })
})

describe('collectCompactableToolIds', () => {
  it('returns empty array for no messages', () => {
    expect(collectCompactableToolIds([])).toEqual([])
  })

  it('returns empty array for user-only messages', () => {
    const msgs: NormalizedMessage[] = [
      { uuid: '1', role: 'user', content: 'hello', timestamp: new Date() },
    ]
    expect(collectCompactableToolIds(msgs)).toEqual([])
  })

  it('returns empty array for non-compactable tools', () => {
    const msgs = [makeAssistantWithTool('a1', 'tu1', 'CustomTool')]
    expect(collectCompactableToolIds(msgs)).toEqual([])
  })

  it('collects ids from compactable tools in order', () => {
    const msgs = [
      makeAssistantWithTool('a1', 'tu1', 'Read'),
      makeToolResult('u1', 'tu1'),
      makeAssistantWithTool('a2', 'tu2', 'Grep'),
      makeToolResult('u2', 'tu2'),
      makeAssistantWithTool('a3', 'tu3', 'Bash'),
      makeToolResult('u3', 'tu3'),
    ]
    expect(collectCompactableToolIds(msgs)).toEqual(['tu1', 'tu2', 'tu3'])
  })

  it('skips assistant messages with string content', () => {
    const msgs: NormalizedMessage[] = [
      { uuid: 'a1', role: 'assistant', content: 'just text', timestamp: new Date() },
      makeAssistantWithTool('a2', 'tu1', 'Read'),
    ]
    expect(collectCompactableToolIds(msgs)).toEqual(['tu1'])
  })

  it('handles mixed compactable and non-compactable in same message', () => {
    const msgs: NormalizedMessage[] = [
      {
        uuid: 'a1',
        role: 'assistant',
        content: [
          { type: 'tool_use', id: 'tu1', name: 'Read', input: {} },
          { type: 'tool_use', id: 'tu2', name: 'CustomTool', input: {} },
          { type: 'tool_use', id: 'tu3', name: 'Bash', input: {} },
        ],
        timestamp: new Date(),
      },
    ]
    expect(collectCompactableToolIds(msgs)).toEqual(['tu1', 'tu3'])
  })
})

describe('partitionToolIds', () => {
  it('keeps recent and clears the rest', () => {
    const ids = ['tu1', 'tu2', 'tu3', 'tu4', 'tu5']
    const { keepSet, clearSet } = partitionToolIds(ids, 2)
    expect(keepSet).toEqual(new Set(['tu4', 'tu5']))
    expect(clearSet).toEqual(new Set(['tu1', 'tu2', 'tu3']))
  })

  it('floors keepRecent to 1', () => {
    const ids = ['tu1', 'tu2']
    const { keepSet, clearSet } = partitionToolIds(ids, 0)
    expect(keepSet).toEqual(new Set(['tu2']))
    expect(clearSet).toEqual(new Set(['tu1']))
  })

  it('returns empty clearSet when all fit in keepRecent', () => {
    const ids = ['tu1', 'tu2']
    const { keepSet, clearSet } = partitionToolIds(ids, 5)
    expect(keepSet).toEqual(new Set(['tu1', 'tu2']))
    expect(clearSet.size).toBe(0)
  })

  it('handles empty ids array', () => {
    const { keepSet, clearSet } = partitionToolIds([], 3)
    expect(keepSet.size).toBe(0)
    expect(clearSet.size).toBe(0)
  })

  it('handles single id', () => {
    const { keepSet, clearSet } = partitionToolIds(['tu1'], 1)
    expect(keepSet).toEqual(new Set(['tu1']))
    expect(clearSet.size).toBe(0)
  })
})

describe('clearToolResults', () => {
  it('clears tool results in clearSet', () => {
    const msgs = [
      makeAssistantWithTool('a1', 'tu1', 'Read'),
      makeToolResult('u1', 'tu1'),
      makeAssistantWithTool('a2', 'tu2', 'Read'),
      makeToolResult('u2', 'tu2'),
    ]
    const clearSet = new Set(['tu1'])
    const { messages, clearedCount } = clearToolResults(msgs, clearSet)
    expect(clearedCount).toBe(1)
    const u1Content = (messages[1]!.content as Array<{ type: string; content?: string }>)[0]
    expect(u1Content?.content).toBe(CLEARED_TOOL_RESULT_MARKER)
    // u2 should be untouched
    const u2Content = (messages[3]!.content as Array<{ type: string; content?: string }>)[0]
    expect(u2Content?.content).toBe('big content here')
  })

  it('does not clear already-cleared results', () => {
    const msgs = [
      makeAssistantWithTool('a1', 'tu1', 'Read'),
      makeToolResult('u1', 'tu1', CLEARED_TOOL_RESULT_MARKER),
    ]
    const { messages, clearedCount } = clearToolResults(msgs, new Set(['tu1']))
    expect(clearedCount).toBe(0)
    expect(messages).toBe(msgs) // no change, same reference
  })

  it('returns same array reference when nothing to clear', () => {
    const msgs = [
      makeAssistantWithTool('a1', 'tu1', 'Read'),
      makeToolResult('u1', 'tu1'),
    ]
    const { messages, clearedCount } = clearToolResults(msgs, new Set())
    expect(clearedCount).toBe(0)
    expect(messages).toBe(msgs)
  })

  it('skips non-user messages and string content', () => {
    const msgs: NormalizedMessage[] = [
      { uuid: 'a1', role: 'assistant', content: 'text', timestamp: new Date() },
      makeToolResult('u1', 'tu1'),
    ]
    const { messages, clearedCount } = clearToolResults(msgs, new Set(['tu1']))
    expect(clearedCount).toBe(1)
    expect(messages[0]!.content).toBe('text') // assistant unchanged
  })

  it('handles multiple tool results in one message', () => {
    const msgs: NormalizedMessage[] = [
      {
        uuid: 'u1',
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'tu1', content: 'result1' },
          { type: 'tool_result', tool_use_id: 'tu2', content: 'result2' },
          { type: 'tool_result', tool_use_id: 'tu3', content: 'result3' },
        ],
        timestamp: new Date(),
      },
    ]
    const { messages, clearedCount } = clearToolResults(msgs, new Set(['tu1', 'tu3']))
    expect(clearedCount).toBe(2)
    const blocks = messages[0]!.content as Array<{ type: string; tool_use_id: string; content: string }>
    expect(blocks[0]!.content).toBe(CLEARED_TOOL_RESULT_MARKER)
    expect(blocks[1]!.content).toBe('result2') // tu2 not in clearSet
    expect(blocks[2]!.content).toBe(CLEARED_TOOL_RESULT_MARKER)
  })
})
