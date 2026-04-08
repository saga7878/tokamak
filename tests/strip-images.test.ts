import { describe, it, expect } from 'vitest'
import { stripImages } from '../src/utils/message-helpers.js'
import type { NormalizedMessage } from '../src/types/message.js'

function makeMsg(content: NormalizedMessage['content']): NormalizedMessage {
  return { uuid: 'x', role: 'user', content, timestamp: new Date() }
}

describe('stripImages', () => {
  it('leaves string-content messages unchanged', () => {
    const msg = makeMsg('hello world')
    const result = stripImages([msg])
    expect(result[0]).toBe(msg) // same reference
  })

  it('replaces image blocks with [image] text placeholder', () => {
    const msg = makeMsg([
      { type: 'text', text: 'look at this' },
      { type: 'image', source: { type: 'base64', data: 'abc123' } },
    ])
    const result = stripImages([msg])
    const content = result[0]!.content as Array<{ type: string; text?: string }>
    expect(content).toHaveLength(2)
    expect(content[1]).toEqual({ type: 'text', text: '[image]' })
    expect(content[0]).toEqual({ type: 'text', text: 'look at this' })
  })

  it('replaces document blocks with [document] text placeholder', () => {
    const msg = makeMsg([
      { type: 'document', source: { type: 'base64', data: 'pdfdata' } },
    ])
    const result = stripImages([msg])
    const content = result[0]!.content as Array<{ type: string; text?: string }>
    expect(content[0]).toEqual({ type: 'text', text: '[document]' })
  })

  it('strips image nested inside tool_result content array', () => {
    const msg = makeMsg([
      {
        type: 'tool_result',
        tool_use_id: 'tu1',
        content: [
          { type: 'text', text: 'result text' },
          { type: 'image', source: { type: 'base64', data: 'img' } },
        ],
      },
    ])
    const result = stripImages([msg])
    const block = (result[0]!.content as Array<{ type: string; content?: unknown }>)[0]!
    expect(block.type).toBe('tool_result')
    const nested = block.content as Array<{ type: string; text?: string }>
    expect(nested).toHaveLength(2)
    expect(nested[1]).toEqual({ type: 'text', text: '[image]' })
  })

  it('strips document nested inside tool_result content array', () => {
    const msg = makeMsg([
      {
        type: 'tool_result',
        tool_use_id: 'tu1',
        content: [
          { type: 'document', source: { type: 'base64', data: 'pdf' } },
        ],
      },
    ])
    const result = stripImages([msg])
    const block = (result[0]!.content as Array<{ type: string; content?: unknown }>)[0]!
    const nested = block.content as Array<{ type: string; text?: string }>
    expect(nested[0]).toEqual({ type: 'text', text: '[document]' })
  })

  it('returns same reference when no media blocks present', () => {
    const msg = makeMsg([{ type: 'text', text: 'no media here' }])
    const result = stripImages([msg])
    expect(result[0]).toBe(msg) // unchanged reference
  })

  it('handles multiple messages, only modifying those with media', () => {
    const msgWithImage = makeMsg([{ type: 'image', source: { type: 'base64', data: 'x' } }])
    const msgPlain = makeMsg('plain text')
    const result = stripImages([msgWithImage, msgPlain])
    // second message should be unchanged reference
    expect(result[1]).toBe(msgPlain)
    // first message should be modified
    expect(result[0]).not.toBe(msgWithImage)
  })
})
