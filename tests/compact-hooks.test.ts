import { describe, it, expect, vi } from 'vitest'
import { CompactHookManager } from '../src/compaction/compact-hooks.js'
import type { CompactHookContext } from '../src/compaction/compact-hooks.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { CompactionResult } from '../src/types/compaction.js'

function makeMsg(uuid: string): NormalizedMessage {
  return { uuid, role: 'user', content: 'hello', timestamp: new Date() }
}

function makeCompactionResult(): CompactionResult {
  return {
    newMessages: [makeMsg('summary')],
    boundaryMarker: {
      uuid: 'b1',
      type: 'compact_boundary',
      trigger: 'auto',
      preCompactTokenCount: 1000,
      timestamp: new Date(),
    },
    preCompactTokenCount: 1000,
    postCompactTokenCount: 200,
    trigger: 'auto',
  }
}

const ctx: CompactHookContext = {
  trigger: 'auto',
  messageCount: 5,
  sessionKey: 'test',
}

describe('CompactHookManager', () => {
  it('starts empty', () => {
    const mgr = new CompactHookManager()
    expect(mgr.getRegistered().pre).toEqual([])
    expect(mgr.getRegistered().post).toEqual([])
  })

  it('registers pre hooks', () => {
    const mgr = new CompactHookManager()
    mgr.registerPre('pre1', vi.fn())
    expect(mgr.getRegistered().pre).toContain('pre1')
  })

  it('registers post hooks', () => {
    const mgr = new CompactHookManager()
    mgr.registerPost('post1', vi.fn())
    expect(mgr.getRegistered().post).toContain('post1')
  })

  it('unregisters pre hook by name', () => {
    const mgr = new CompactHookManager()
    mgr.registerPre('keep', vi.fn())
    mgr.registerPre('remove', vi.fn())
    mgr.unregister('remove')
    expect(mgr.getRegistered().pre).toEqual(['keep'])
  })

  it('unregisters post hook by name', () => {
    const mgr = new CompactHookManager()
    mgr.registerPost('keep', vi.fn())
    mgr.registerPost('remove', vi.fn())
    mgr.unregister('remove')
    expect(mgr.getRegistered().post).toEqual(['keep'])
  })

  it('clear removes all hooks', () => {
    const mgr = new CompactHookManager()
    mgr.registerPre('p1', vi.fn())
    mgr.registerPost('p2', vi.fn())
    mgr.clear()
    expect(mgr.getRegistered().pre).toEqual([])
    expect(mgr.getRegistered().post).toEqual([])
  })

  describe('runPreHooks', () => {
    it('returns original messages when no hooks', async () => {
      const mgr = new CompactHookManager()
      const msgs = [makeMsg('1'), makeMsg('2')]
      const result = await mgr.runPreHooks(msgs, ctx)
      expect(result.cancelled).toBe(false)
      expect(result.messages).toEqual(msgs)
    })

    it('passes messages through hook chain', async () => {
      const mgr = new CompactHookManager()
      const extra = makeMsg('extra')
      mgr.registerPre('add', (msgs) => [...msgs, extra])
      const msgs = [makeMsg('1')]
      const result = await mgr.runPreHooks(msgs, ctx)
      expect(result.messages).toHaveLength(2)
      expect(result.cancelled).toBe(false)
    })

    it('cancels when hook returns null', async () => {
      const mgr = new CompactHookManager()
      mgr.registerPre('cancel', () => null)
      const msgs = [makeMsg('1')]
      const result = await mgr.runPreHooks(msgs, ctx)
      expect(result.cancelled).toBe(true)
    })

    it('stops processing after cancellation', async () => {
      const mgr = new CompactHookManager()
      const fn2 = vi.fn().mockResolvedValue([makeMsg('1')])
      mgr.registerPre('cancel', () => null)
      mgr.registerPre('shouldNotRun', fn2)
      await mgr.runPreHooks([makeMsg('1')], ctx)
      expect(fn2).not.toHaveBeenCalled()
    })

    it('handles async pre hooks', async () => {
      const mgr = new CompactHookManager()
      mgr.registerPre('async', async (msgs) => {
        await Promise.resolve()
        return [...msgs, makeMsg('added')]
      })
      const result = await mgr.runPreHooks([makeMsg('1')], ctx)
      expect(result.messages).toHaveLength(2)
    })
  })

  describe('runPostHooks', () => {
    it('returns messages unchanged when no hooks', async () => {
      const mgr = new CompactHookManager()
      const msgs = [makeMsg('1')]
      const result = await mgr.runPostHooks(msgs, makeCompactionResult(), ctx)
      expect(result).toEqual(msgs)
    })

    it('passes messages and result through hook chain', async () => {
      const mgr = new CompactHookManager()
      const extra = makeMsg('injected')
      mgr.registerPost('inject', (msgs) => [...msgs, extra])
      const result = await mgr.runPostHooks([makeMsg('1')], makeCompactionResult(), ctx)
      expect(result).toHaveLength(2)
    })

    it('chains multiple post hooks', async () => {
      const mgr = new CompactHookManager()
      mgr.registerPost('add1', (msgs) => [...msgs, makeMsg('x1')])
      mgr.registerPost('add2', (msgs) => [...msgs, makeMsg('x2')])
      const result = await mgr.runPostHooks([makeMsg('base')], makeCompactionResult(), ctx)
      expect(result).toHaveLength(3)
    })

    it('passes CompactionResult to each hook', async () => {
      const mgr = new CompactHookManager()
      let received: CompactionResult | undefined
      mgr.registerPost('capture', (msgs, res) => { received = res; return msgs })
      const compResult = makeCompactionResult()
      await mgr.runPostHooks([makeMsg('1')], compResult, ctx)
      expect(received).toBe(compResult)
    })
  })
})
