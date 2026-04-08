import { describe, it, expect } from 'vitest'
import { groupMessagesByApiRound, flattenApiRounds } from '../src/utils/grouping.js'
import type { NormalizedMessage } from '../src/types/message.js'

function makeMsg(
  uuid: string,
  role: NormalizedMessage['role'],
  text: string,
  messageId?: string,
): NormalizedMessage {
  const msg: NormalizedMessage = { uuid, role, content: text, timestamp: new Date() }
  if (messageId !== undefined) msg.messageId = messageId
  return msg
}

describe('groupMessagesByApiRound', () => {
  it('returns empty array for empty input', () => {
    expect(groupMessagesByApiRound([])).toEqual([])
  })

  it('groups single user message into one round', () => {
    const msgs = [makeMsg('1', 'user', 'hello')]
    const rounds = groupMessagesByApiRound(msgs)
    expect(rounds).toHaveLength(1)
    expect(rounds[0]!.messages).toHaveLength(1)
  })

  it('user+assistant splits into two rounds (boundary before assistant)', () => {
    // Each new assistant message triggers a new group boundary.
    // Group 0: messages before the first assistant = [user]
    // Group 1: [assistant] and subsequent messages
    const msgs = [makeMsg('1', 'user', 'hello'), makeMsg('2', 'assistant', 'hi')]
    const rounds = groupMessagesByApiRound(msgs)
    expect(rounds).toHaveLength(2)
    expect(rounds[0]!.messages).toHaveLength(1) // [user]
    expect(rounds[1]!.messages).toHaveLength(1) // [assistant]
  })

  it('splits into three rounds for two Q&A pairs', () => {
    // [u1] [a1, u2] [a2] — boundary before each new assistant message
    const msgs = [
      makeMsg('1', 'user', 'q1'),
      makeMsg('2', 'assistant', 'a1'),
      makeMsg('3', 'user', 'q2'),
      makeMsg('4', 'assistant', 'a2'),
    ]
    const rounds = groupMessagesByApiRound(msgs)
    expect(rounds).toHaveLength(3)
    expect(rounds[0]!.messages.map(m => m.uuid)).toEqual(['1'])
    expect(rounds[1]!.messages.map(m => m.uuid)).toEqual(['2', '3'])
    expect(rounds[2]!.messages.map(m => m.uuid)).toEqual(['4'])
  })

  it('groups messages with same messageId into same round (streaming)', () => {
    // Streaming: same messageId → no new boundary between the two assistant chunks.
    // Group 0: [user] (before first assistant)
    // Group 1: [assistant-thinking, assistant-answer] (same messageId = same round)
    const msgs = [
      makeMsg('1', 'user', 'question'),
      makeMsg('2', 'assistant', 'thinking...', 'msg-X'),
      makeMsg('3', 'assistant', 'answer', 'msg-X'),
    ]
    const rounds = groupMessagesByApiRound(msgs)
    expect(rounds).toHaveLength(2)
    expect(rounds[1]!.messages).toHaveLength(2) // both assistant chunks in same round
  })

  it('splits into new round when messageId changes', () => {
    // [user] [assistant-A, user] [assistant-B] = 3 rounds
    const msgs = [
      makeMsg('1', 'user', 'q1'),
      makeMsg('2', 'assistant', 'a1', 'msg-A'),
      makeMsg('3', 'user', 'q2'),
      makeMsg('4', 'assistant', 'a2', 'msg-B'),
    ]
    const rounds = groupMessagesByApiRound(msgs)
    expect(rounds).toHaveLength(3)
  })

  it('treats undefined messageId as unique per message', () => {
    // Two assistant messages without messageId = two separate boundaries = 3 rounds
    const msgs = [
      makeMsg('1', 'user', 'q1'),
      makeMsg('2', 'assistant', 'a1'),
      makeMsg('3', 'user', 'q2'),
      makeMsg('4', 'assistant', 'a2'),
    ]
    const rounds = groupMessagesByApiRound(msgs)
    expect(rounds).toHaveLength(3)
  })

  it('records messageId on the round that contains the assistant message', () => {
    // Group 0 = [user] has no assistant → messageId: null
    // Group 1 = [assistant('mid-1')] → messageId: 'mid-1'
    const msgs = [
      makeMsg('1', 'user', 'q1'),
      makeMsg('2', 'assistant', 'a1', 'mid-1'),
    ]
    const rounds = groupMessagesByApiRound(msgs)
    expect(rounds[0]!.messageId).toBeNull()
    expect(rounds[1]!.messageId).toBe('mid-1')
  })

  it('records null messageId when no assistant message in round', () => {
    const msgs = [makeMsg('1', 'user', 'hello')]
    const rounds = groupMessagesByApiRound(msgs)
    expect(rounds[0]!.messageId).toBeNull()
  })

  it('handles multiple rounds correctly', () => {
    // [u1] [a1, u2] [a2, u3] [a3] = 4 rounds
    const msgs = [
      makeMsg('1', 'user', 'q1'),
      makeMsg('2', 'assistant', 'a1'),
      makeMsg('3', 'user', 'q2'),
      makeMsg('4', 'assistant', 'a2'),
      makeMsg('5', 'user', 'q3'),
      makeMsg('6', 'assistant', 'a3'),
    ]
    const rounds = groupMessagesByApiRound(msgs)
    expect(rounds).toHaveLength(4)
  })
})

describe('flattenApiRounds', () => {
  it('returns empty array for empty rounds', () => {
    expect(flattenApiRounds([])).toEqual([])
  })

  it('flattens single round', () => {
    const msgs = [makeMsg('1', 'user', 'hi'), makeMsg('2', 'assistant', 'hello')]
    const rounds = groupMessagesByApiRound(msgs)
    const flat = flattenApiRounds(rounds)
    expect(flat).toHaveLength(2)
    expect(flat[0]!.uuid).toBe('1')
    expect(flat[1]!.uuid).toBe('2')
  })

  it('flattens multiple rounds maintaining order', () => {
    const msgs = [
      makeMsg('1', 'user', 'q1'),
      makeMsg('2', 'assistant', 'a1'),
      makeMsg('3', 'user', 'q2'),
      makeMsg('4', 'assistant', 'a2'),
    ]
    const rounds = groupMessagesByApiRound(msgs)
    const flat = flattenApiRounds(rounds)
    expect(flat).toHaveLength(4)
    expect(flat.map(m => m.uuid)).toEqual(['1', '2', '3', '4'])
  })
})
