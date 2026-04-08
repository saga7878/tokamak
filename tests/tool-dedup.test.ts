import { describe, it, expect } from 'vitest'
import { runToolDedup } from '../src/compaction/tool-dedup.js'
import type { NormalizedMessage, ContentBlock, ToolUseBlock } from '../src/types/message.js'

function makeMsg(
  uuid: string,
  role: 'user' | 'assistant',
  content: ContentBlock[] | string,
): NormalizedMessage {
  return { uuid, role, content, timestamp: new Date() }
}

function toolUse(id: string, name: string, input: Record<string, unknown>): ToolUseBlock {
  return { type: 'tool_use', id, name, input }
}

function toolResult(toolUseId: string, resultContent: string): ContentBlock {
  return { type: 'tool_result', tool_use_id: toolUseId, content: resultContent }
}

describe('runToolDedup', () => {
  it('returns unchanged messages when no duplicates', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('m1', 'assistant', [toolUse('t1', 'Read', { file_path: '/a.ts' })]),
      makeMsg('m2', 'user', [toolResult('t1', 'file content')]),
      makeMsg('m3', 'assistant', [toolUse('t2', 'Read', { file_path: '/b.ts' })]),
      makeMsg('m4', 'user', [toolResult('t2', 'other content')]),
    ]
    const result = runToolDedup(msgs)
    expect(result.removedCount).toBe(0)
    expect(result.messages.length).toBe(4)
  })

  it('removes earlier duplicate Read calls and keeps latest', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('m1', 'assistant', [toolUse('t1', 'Read', { file_path: '/a.ts' })]),
      makeMsg('m2', 'user', [toolResult('t1', 'file content v1')]),
      makeMsg('m3', 'assistant', [toolUse('t2', 'Read', { file_path: '/a.ts' })]),
      makeMsg('m4', 'user', [toolResult('t2', 'file content v2')]),
    ]
    const result = runToolDedup(msgs)
    expect(result.removedCount).toBe(1)
    expect(result.removedByTool.get('Read')).toBe(1)
    // The later tool_use should remain
    const hasT2 = result.messages.some(m => {
      if (typeof m.content === 'string') return false
      return (m.content as ContentBlock[]).some(
        (b): b is ToolUseBlock => b.type === 'tool_use' && b.id === 't2',
      )
    })
    expect(hasT2).toBe(true)
  })

  it('preserveLatest=false keeps earliest instead', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('m1', 'assistant', [toolUse('t1', 'Read', { file_path: '/a.ts' })]),
      makeMsg('m2', 'user', [toolResult('t1', 'file content v1')]),
      makeMsg('m3', 'assistant', [toolUse('t2', 'Read', { file_path: '/a.ts' })]),
      makeMsg('m4', 'user', [toolResult('t2', 'file content v2')]),
    ]
    const result = runToolDedup(msgs, { preserveLatest: false })
    expect(result.removedCount).toBe(1)
    // The earlier tool_use should remain
    const hasT1 = result.messages.some(m => {
      if (typeof m.content === 'string') return false
      return (m.content as ContentBlock[]).some(
        (b): b is ToolUseBlock => b.type === 'tool_use' && b.id === 't1',
      )
    })
    expect(hasT1).toBe(true)
  })

  it('handles mixed tool types correctly', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('m1', 'assistant', [toolUse('t1', 'Read', { file_path: '/a.ts' })]),
      makeMsg('m2', 'user', [toolResult('t1', 'content')]),
      makeMsg('m3', 'assistant', [toolUse('t2', 'Bash', { command: 'ls' })]),
      makeMsg('m4', 'user', [toolResult('t2', 'output')]),
      makeMsg('m5', 'assistant', [toolUse('t3', 'Read', { file_path: '/a.ts' })]),
      makeMsg('m6', 'user', [toolResult('t3', 'content v2')]),
      makeMsg('m7', 'assistant', [toolUse('t4', 'Bash', { command: 'ls' })]),
      makeMsg('m8', 'user', [toolResult('t4', 'output v2')]),
    ]
    const result = runToolDedup(msgs)
    expect(result.removedCount).toBe(2)
    expect(result.removedByTool.get('Read')).toBe(1)
    expect(result.removedByTool.get('Bash')).toBe(1)
  })

  it('handles multi-block messages by filtering individual blocks', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('m1', 'assistant', [
        toolUse('t1', 'Read', { file_path: '/a.ts' }),
        toolUse('t2', 'Grep', { pattern: 'foo', path: '/src' }),
      ]),
      makeMsg('m2', 'user', [toolResult('t1', 'content'), toolResult('t2', 'grep output')]),
      makeMsg('m3', 'assistant', [toolUse('t3', 'Read', { file_path: '/a.ts' })]),
      makeMsg('m4', 'user', [toolResult('t3', 'content v2')]),
    ]
    const result = runToolDedup(msgs)
    expect(result.removedCount).toBe(1)
    // m1 should still have the Grep tool_use
    const m1 = result.messages.find(m => m.uuid === 'm1')
    expect(m1).toBeDefined()
    if (m1 && typeof m1.content !== 'string') {
      const blocks = m1.content as ContentBlock[]
      expect(blocks.some(b => b.type === 'tool_use' && (b as ToolUseBlock).name === 'Grep')).toBe(true)
    }
  })

  it('supports custom normalizer', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('m1', 'assistant', [toolUse('t1', 'MyTool', { a: 1, b: 'ignore' })]),
      makeMsg('m2', 'user', [toolResult('t1', 'result1')]),
      makeMsg('m3', 'assistant', [toolUse('t2', 'MyTool', { a: 1, b: 'different' })]),
      makeMsg('m4', 'user', [toolResult('t2', 'result2')]),
    ]
    const result = runToolDedup(msgs, {
      inputNormalizers: new Map([['MyTool', (input) => ({ a: input.a })]]),
    })
    expect(result.removedCount).toBe(1)
  })

  it('returns empty result for empty array', () => {
    const result = runToolDedup([])
    expect(result.removedCount).toBe(0)
    expect(result.messages).toEqual([])
    expect(result.deduped).toBe(false)
  })

  it('does not remove non-duplicate tool calls', () => {
    const msgs: NormalizedMessage[] = [
      makeMsg('m1', 'assistant', [toolUse('t1', 'Read', { file_path: '/a.ts' })]),
      makeMsg('m2', 'user', [toolResult('t1', 'content')]),
      makeMsg('m3', 'assistant', [toolUse('t2', 'Read', { file_path: '/b.ts' })]),
      makeMsg('m4', 'user', [toolResult('t2', 'other content')]),
    ]
    const result = runToolDedup(msgs)
    expect(result.removedCount).toBe(0)
    expect(result.messages.length).toBe(4)
  })
})
