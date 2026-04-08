import { describe, it, expect } from 'vitest'
import { ConversationTreeManager } from '../src/context/conversation-tree.js'
import type { NormalizedMessage } from '../src/types/message.js'

function makeMsg(uuid: string, role: NormalizedMessage['role'] = 'user'): NormalizedMessage {
  return { uuid, role, content: `msg-${uuid}`, timestamp: new Date() }
}

describe('ConversationTreeManager', () => {
  it('linear path (no branches) resolves identically to input order', () => {
    const tree = new ConversationTreeManager()
    const msgs = [makeMsg('a'), makeMsg('b', 'assistant'), makeMsg('c')]
    tree.addMessage(msgs[0]!)
    tree.addMessage(msgs[1]!)
    tree.addMessage(msgs[2]!)

    const resolved = tree.resolveActivePath(msgs)
    expect(resolved.map(m => m.uuid)).toEqual(['a', 'b', 'c'])
  })

  it('addMessage sets root on first call', () => {
    const tree = new ConversationTreeManager()
    const msg = makeMsg('root-msg')
    tree.addMessage(msg)

    // The resolved path should contain the root
    const resolved = tree.resolveActivePath([msg])
    expect(resolved).toHaveLength(1)
    expect(resolved[0]!.uuid).toBe('root-msg')
  })

  it('createBranch creates a new branch from pivot point', () => {
    const tree = new ConversationTreeManager()
    const msgs = [makeMsg('a'), makeMsg('b', 'assistant')]
    tree.addMessage(msgs[0]!)
    tree.addMessage(msgs[1]!)

    const branchId = tree.createBranch('a', 'testing alternate path')
    expect(branchId).toBeTruthy()
    expect(typeof branchId).toBe('string')

    const branches = tree.getBranches()
    expect(branches).toHaveLength(2) // main + new branch
    const newBranch = branches.find(b => b.id === branchId)
    expect(newBranch).toBeDefined()
    expect(newBranch!.pivotMessageUuid).toBe('a')
    expect(newBranch!.creationReason).toBe('testing alternate path')
  })

  it('switchBranch changes active branch', () => {
    const tree = new ConversationTreeManager()
    tree.addMessage(makeMsg('a'))

    const branchId = tree.createBranch('a')
    const mainBranch = tree.getActiveBranch()

    tree.switchBranch(branchId)
    const activeBranch = tree.getActiveBranch()
    expect(activeBranch.id).toBe(branchId)
    expect(activeBranch.id).not.toBe(mainBranch.id)
  })

  it('resolveActivePath after branch returns only main path messages', () => {
    const tree = new ConversationTreeManager()
    const msgA = makeMsg('a')
    const msgB = makeMsg('b', 'assistant')
    const msgC = makeMsg('c')
    tree.addMessage(msgA)
    tree.addMessage(msgB)

    // Create branch from 'a', switch to it, add message on the branch
    const branchId = tree.createBranch('a')
    tree.switchBranch(branchId)
    tree.addMessage(msgC, 'a') // child of 'a' on new branch

    // Switch back to main
    const mainBranch = tree.getBranches().find(b => b.parentBranchId === null)!
    tree.switchBranch(mainBranch.id)

    const allMsgs = [msgA, msgB, msgC]
    const resolved = tree.resolveActivePath(allMsgs)
    // Should only include a and b (main branch), not c (other branch)
    expect(resolved.map(m => m.uuid)).toEqual(['a', 'b'])
  })

  it('resolveActivePath after switch to new branch returns branched path', () => {
    const tree = new ConversationTreeManager()
    const msgA = makeMsg('a')
    const msgB = makeMsg('b', 'assistant')
    const msgC = makeMsg('c')
    tree.addMessage(msgA)
    tree.addMessage(msgB)

    // Create branch from 'a', switch to it, add message on the branch
    const branchId = tree.createBranch('a')
    tree.switchBranch(branchId)
    tree.addMessage(msgC, 'a') // child of 'a' on new branch

    const allMsgs = [msgA, msgB, msgC]
    const resolved = tree.resolveActivePath(allMsgs)
    // Should include a and c (branched path), not b
    expect(resolved.map(m => m.uuid)).toEqual(['a', 'c'])
  })

  it('mergeBranch moves messages to target', () => {
    const tree = new ConversationTreeManager()
    const msgA = makeMsg('a')
    const msgC = makeMsg('c')
    tree.addMessage(msgA)

    const branchId = tree.createBranch('a')
    tree.switchBranch(branchId)
    tree.addMessage(msgC, 'a')

    // Merge branch into main
    const mainBranch = tree.getBranches().find(b => b.parentBranchId === null)!
    const mergedUuids = tree.mergeBranch(branchId, mainBranch.id)
    expect(mergedUuids).toContain('c')
  })

  it('getBranches returns all branches', () => {
    const tree = new ConversationTreeManager()
    tree.addMessage(makeMsg('a'))
    tree.createBranch('a')
    tree.createBranch('a')

    const branches = tree.getBranches()
    expect(branches).toHaveLength(3) // main + 2
  })

  it('getActiveBranch returns current active', () => {
    const tree = new ConversationTreeManager()
    tree.addMessage(makeMsg('a'))

    const active = tree.getActiveBranch()
    expect(active).toBeDefined()
    expect(active.id).toBeTruthy()
    // Active branch should be the main branch initially
    expect(active.parentBranchId).toBeNull()
  })

  it('getCompactionState returns defaults for new branch', () => {
    const tree = new ConversationTreeManager()
    tree.addMessage(makeMsg('a'))

    const active = tree.getActiveBranch()
    const state = tree.getCompactionState(active.id)
    expect(state.branchId).toBe(active.id)
    expect(state.lastCompactSummaryUuid).toBeNull()
    expect(state.lastCompactTokenCount).toBe(0)
    expect(state.compactionCount).toBe(0)
  })

  it('updateCompactionState stores state', () => {
    const tree = new ConversationTreeManager()
    tree.addMessage(makeMsg('a'))

    const active = tree.getActiveBranch()
    tree.updateCompactionState(active.id, {
      lastCompactSummaryUuid: 'summary-1',
      lastCompactTokenCount: 5000,
      compactionCount: 1,
    })

    const state = tree.getCompactionState(active.id)
    expect(state.lastCompactSummaryUuid).toBe('summary-1')
    expect(state.lastCompactTokenCount).toBe(5000)
    expect(state.compactionCount).toBe(1)
  })

  it('toJSON/fromJSON round-trip preserves structure', () => {
    const tree = new ConversationTreeManager()
    const msgs = [makeMsg('a'), makeMsg('b', 'assistant'), makeMsg('c')]
    tree.addMessage(msgs[0]!)
    tree.addMessage(msgs[1]!)

    const branchId = tree.createBranch('a', 'test branch')
    tree.switchBranch(branchId)
    tree.addMessage(msgs[2]!, 'a')

    tree.updateCompactionState(branchId, {
      lastCompactSummaryUuid: 'sum-1',
      compactionCount: 2,
    })

    const json = tree.toJSON()
    const restored = ConversationTreeManager.fromJSON(json)

    // Verify branches match
    expect(restored.getBranches()).toHaveLength(tree.getBranches().length)

    // Verify active branch is preserved
    expect(restored.getActiveBranch().id).toBe(branchId)

    // Verify compaction state is preserved
    const restoredState = restored.getCompactionState(branchId)
    expect(restoredState.lastCompactSummaryUuid).toBe('sum-1')
    expect(restoredState.compactionCount).toBe(2)

    // Verify resolve works the same
    const resolvedOriginal = tree.resolveActivePath(msgs)
    const resolvedRestored = restored.resolveActivePath(msgs)
    expect(resolvedRestored.map(m => m.uuid)).toEqual(resolvedOriginal.map(m => m.uuid))

    // Verify Date objects are restored
    const restoredBranches = restored.getBranches()
    for (const branch of restoredBranches) {
      expect(branch.createdAt).toBeInstanceOf(Date)
    }
  })

  it('createBranch throws for non-existent pivot', () => {
    const tree = new ConversationTreeManager()
    tree.addMessage(makeMsg('a'))

    expect(() => tree.createBranch('non-existent')).toThrow()
  })

  it('switchBranch throws for non-existent branch', () => {
    const tree = new ConversationTreeManager()
    tree.addMessage(makeMsg('a'))

    expect(() => tree.switchBranch('non-existent-branch')).toThrow()
  })
})
