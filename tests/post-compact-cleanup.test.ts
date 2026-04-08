import { describe, it, expect, vi } from 'vitest'
import { PostCompactCleanupChain } from '../src/compaction/post-compact-cleanup.js'
import type { CleanupContext } from '../src/compaction/post-compact-cleanup.js'

const ctx: CleanupContext = {
  compactionType: 'full',
  isMainThread: true,
  sessionKey: 'test-session',
}

describe('PostCompactCleanupChain', () => {
  it('starts with no registered callbacks', () => {
    const chain = new PostCompactCleanupChain()
    expect(chain.getRegistered()).toEqual([])
  })

  it('registers a callback', () => {
    const chain = new PostCompactCleanupChain()
    chain.register('cleanup1', vi.fn())
    expect(chain.getRegistered()).toContain('cleanup1')
  })

  it('registers multiple callbacks', () => {
    const chain = new PostCompactCleanupChain()
    chain.register('a', vi.fn())
    chain.register('b', vi.fn())
    chain.register('c', vi.fn())
    expect(chain.getRegistered()).toEqual(['a', 'b', 'c'])
  })

  it('unregisters a callback by name', () => {
    const chain = new PostCompactCleanupChain()
    chain.register('keep', vi.fn())
    chain.register('remove', vi.fn())
    chain.unregister('remove')
    expect(chain.getRegistered()).toEqual(['keep'])
    expect(chain.getRegistered()).not.toContain('remove')
  })

  it('run executes all callbacks', async () => {
    const chain = new PostCompactCleanupChain()
    const fn1 = vi.fn()
    const fn2 = vi.fn()
    chain.register('fn1', fn1)
    chain.register('fn2', fn2)
    await chain.run(ctx)
    expect(fn1).toHaveBeenCalledWith(ctx)
    expect(fn2).toHaveBeenCalledWith(ctx)
  })

  it('run passes correct context to callbacks', async () => {
    const chain = new PostCompactCleanupChain()
    let received: CleanupContext | undefined
    chain.register('capture', (c) => { received = c })
    await chain.run(ctx)
    expect(received).toEqual(ctx)
  })

  it('run returns empty failures array when all succeed', async () => {
    const chain = new PostCompactCleanupChain()
    chain.register('ok', vi.fn())
    const failures = await chain.run(ctx)
    expect(failures).toEqual([])
  })

  it('run continues and collects name when one callback throws', async () => {
    const chain = new PostCompactCleanupChain()
    const fn2 = vi.fn()
    chain.register('fail', () => { throw new Error('oops') })
    chain.register('ok', fn2)
    const failures = await chain.run(ctx)
    expect(failures).toContain('fail')
    expect(fn2).toHaveBeenCalled()
  })

  it('run handles async callbacks', async () => {
    const chain = new PostCompactCleanupChain()
    let done = false
    chain.register('async', async () => {
      await Promise.resolve()
      done = true
    })
    await chain.run(ctx)
    expect(done).toBe(true)
  })

  it('run handles async callback that rejects', async () => {
    const chain = new PostCompactCleanupChain()
    chain.register('asyncFail', async () => { throw new Error('async error') })
    const failures = await chain.run(ctx)
    expect(failures).toContain('asyncFail')
  })

  it('clear removes all callbacks', () => {
    const chain = new PostCompactCleanupChain()
    chain.register('a', vi.fn())
    chain.register('b', vi.fn())
    chain.clear()
    expect(chain.getRegistered()).toEqual([])
  })

  it('run returns empty array when no callbacks registered', async () => {
    const chain = new PostCompactCleanupChain()
    const failures = await chain.run(ctx)
    expect(failures).toEqual([])
  })
})
