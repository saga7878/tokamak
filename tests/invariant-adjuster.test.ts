import { describe, it, expect } from 'vitest'
import { adjustIndexToPreserveAPIInvariants } from '../src/compaction/session-memory/invariant-adjuster.js'
import type { NormalizedMessage } from '../src/types/message.js'

function makeMsg(
  uuid: string,
  role: NormalizedMessage['role'],
  content: NormalizedMessage['content'],
  messageId?: string,
): NormalizedMessage {
  const msg: NormalizedMessage = { uuid, role, content, timestamp: new Date() }
  if (messageId !== undefined) msg.messageId = messageId
  return msg
}

describe('adjustIndexToPreserveAPIInvariants', () => {
  it('returns startIndex unchanged when startIndex is 0', () => {
    const messages = [makeMsg('1', 'user', 'hello')]
    expect(adjustIndexToPreserveAPIInvariants(messages, 0)).toBe(0)
  })

  it('returns startIndex unchanged when no tool pairs involved', () => {
    const messages = [
      makeMsg('1', 'user', 'hello'),
      makeMsg('2', 'assistant', 'world'),
      makeMsg('3', 'user', 'question'),
    ]
    expect(adjustIndexToPreserveAPIInvariants(messages, 2)).toBe(2)
  })

  it('Step 1: moves startIndex back to include orphaned tool_use', () => {
    // tool_use at index 1, tool_result at index 2
    // startIndex=2 would cut off the tool_use → must expand to 1
    const messages = [
      makeMsg('1', 'user', 'hello'),
      makeMsg('2', 'assistant', [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: {} }]),
      makeMsg('3', 'user', [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'result' }]),
    ]
    expect(adjustIndexToPreserveAPIInvariants(messages, 2)).toBe(1)
  })

  it('Step 1: does not move back when tool_use is already in kept range', () => {
    const messages = [
      makeMsg('1', 'user', 'hello'),
      makeMsg('2', 'assistant', [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: {} }]),
      makeMsg('3', 'user', [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'result' }]),
    ]
    // startIndex=1 already includes the tool_use
    expect(adjustIndexToPreserveAPIInvariants(messages, 1)).toBe(1)
  })

  it('Step 2: moves startIndex back to include thinking block with same messageId', () => {
    // Index 0: thinking block (messageId=X)
    // Index 1: tool_use (messageId=X) ← startIndex would cut off thinking
    // Index 2: tool_result
    const messages = [
      makeMsg('1', 'assistant', [{ type: 'text', text: '[thinking]' }], 'msg-X'),
      makeMsg('2', 'assistant', [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: {} }], 'msg-X'),
      makeMsg('3', 'user', [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'result' }]),
    ]
    // startIndex=1: tool_use is in range but thinking block at 0 shares same messageId
    // Step 1 would not move (tool_use is in range). Step 2 should move to 0.
    expect(adjustIndexToPreserveAPIInvariants(messages, 1)).toBe(0)
  })

  it('handles startIndex at messages.length (no-op)', () => {
    const messages = [makeMsg('1', 'user', 'hello')]
    expect(adjustIndexToPreserveAPIInvariants(messages, 1)).toBe(1)
  })
})
