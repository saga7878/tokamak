import type { NormalizedMessage } from '../types/message.js'
import type { BranchId, ConversationTreeNode, BranchMetadata, BranchCompactionState } from '../types/tree.js'
import { createUUID } from '../utils/message-helpers.js'

export class ConversationTreeManager {
  private nodes = new Map<string, ConversationTreeNode>()
  private branches = new Map<BranchId, BranchMetadata>()
  private compactionStates = new Map<BranchId, BranchCompactionState>()
  private _activeBranchId: BranchId
  private _mainBranchId: BranchId
  private _rootUuid: string | null = null

  constructor() {
    const mainId = createUUID()
    this._mainBranchId = mainId
    this._activeBranchId = mainId
    this.branches.set(mainId, {
      id: mainId,
      pivotMessageUuid: '',
      parentBranchId: null,
      createdAt: new Date(),
      messageCount: 0,
      hasCompactionState: false,
    })
  }

  addMessage(message: NormalizedMessage, parentUuid?: string): void {
    const branchMeta = this.branches.get(this._activeBranchId)
    if (!branchMeta) {
      throw new Error(`Active branch ${this._activeBranchId} not found`)
    }

    let resolvedParentUuid: string | null = null

    if (parentUuid !== undefined) {
      resolvedParentUuid = parentUuid
    } else if (this._rootUuid !== null) {
      // Find the current leaf of the active branch
      resolvedParentUuid = this.findLeafOfBranch(this._activeBranchId)
    }

    const node: ConversationTreeNode = {
      messageUuid: message.uuid,
      parentUuid: resolvedParentUuid,
      childrenUuids: [],
      branchId: this._activeBranchId,
      depthInBranch: branchMeta.messageCount,
    }

    this.nodes.set(message.uuid, node)

    if (this._rootUuid === null) {
      this._rootUuid = message.uuid
    }

    // Add as child of parent
    if (resolvedParentUuid !== null) {
      const parentNode = this.nodes.get(resolvedParentUuid)
      if (parentNode) {
        parentNode.childrenUuids.push(message.uuid)
      }
    }

    branchMeta.messageCount++
  }

  createBranch(pivotMessageUuid: string, reason?: string): BranchId {
    const pivotNode = this.nodes.get(pivotMessageUuid)
    if (!pivotNode) {
      throw new Error(`Pivot message ${pivotMessageUuid} not found in tree`)
    }

    const newBranchId = createUUID()
    this.branches.set(newBranchId, {
      id: newBranchId,
      pivotMessageUuid,
      parentBranchId: pivotNode.branchId,
      creationReason: reason,
      createdAt: new Date(),
      messageCount: 0,
      hasCompactionState: false,
    })

    return newBranchId
  }

  switchBranch(branchId: BranchId): void {
    if (!this.branches.has(branchId)) {
      throw new Error(`Branch ${branchId} not found`)
    }
    this._activeBranchId = branchId
  }

  mergeBranch(sourceBranchId: BranchId, targetBranchId?: BranchId): string[] {
    const target = targetBranchId ?? this._mainBranchId
    const targetMeta = this.branches.get(target)
    if (!targetMeta) {
      throw new Error(`Target branch ${target} not found`)
    }

    const mergedUuids: string[] = []
    for (const [uuid, node] of this.nodes) {
      if (node.branchId === sourceBranchId) {
        node.branchId = target
        mergedUuids.push(uuid)
      }
    }

    targetMeta.messageCount += mergedUuids.length

    return mergedUuids
  }

  resolveActivePath(allMessages: NormalizedMessage[]): NormalizedMessage[] {
    if (this._rootUuid === null) {
      return []
    }

    // Build the set of valid UUIDs by walking the tree from root
    const validUuids = new Set<string>()
    this.walkTree(this._rootUuid, validUuids)

    // Filter allMessages to only include those in the valid path, maintaining original order
    return allMessages.filter(m => validUuids.has(m.uuid))
  }

  getCompactionState(branchId: BranchId): BranchCompactionState {
    const stored = this.compactionStates.get(branchId)
    if (stored) {
      return stored
    }
    return {
      branchId,
      lastCompactSummaryUuid: null,
      lastCompactTokenCount: 0,
      compactionCount: 0,
    }
  }

  updateCompactionState(branchId: BranchId, state: Partial<BranchCompactionState>): void {
    const current = this.getCompactionState(branchId)
    const updated: BranchCompactionState = {
      ...current,
      ...state,
      branchId, // ensure branchId is always correct
    }
    this.compactionStates.set(branchId, updated)

    const branchMeta = this.branches.get(branchId)
    if (branchMeta) {
      branchMeta.hasCompactionState = true
    }
  }

  getBranches(): BranchMetadata[] {
    return Array.from(this.branches.values())
  }

  getActiveBranch(): BranchMetadata {
    const branch = this.branches.get(this._activeBranchId)
    if (!branch) {
      throw new Error(`Active branch ${this._activeBranchId} not found`)
    }
    return branch
  }

  toJSON(): object {
    return {
      nodes: Array.from(this.nodes.entries()),
      branches: Array.from(this.branches.entries()).map(([id, meta]) => [
        id,
        { ...meta, createdAt: meta.createdAt.toISOString() },
      ]),
      compactionStates: Array.from(this.compactionStates.entries()),
      activeBranchId: this._activeBranchId,
      mainBranchId: this._mainBranchId,
      rootUuid: this._rootUuid,
    }
  }

  static fromJSON(data: unknown): ConversationTreeManager {
    const d = data as {
      nodes: [string, ConversationTreeNode][]
      branches: [string, BranchMetadata & { createdAt: string }][]
      compactionStates: [string, BranchCompactionState][]
      activeBranchId: string
      mainBranchId: string
      rootUuid: string | null
    }

    const manager = new ConversationTreeManager()

    // Clear the default main branch created by constructor
    manager.nodes.clear()
    manager.branches.clear()
    manager.compactionStates.clear()

    // Restore nodes
    for (const [uuid, node] of d.nodes) {
      manager.nodes.set(uuid, node)
    }

    // Restore branches with Date restoration
    for (const [id, meta] of d.branches) {
      manager.branches.set(id, {
        ...meta,
        createdAt: new Date(meta.createdAt),
      })
    }

    // Restore compaction states
    for (const [id, state] of d.compactionStates) {
      manager.compactionStates.set(id, state)
    }

    manager._activeBranchId = d.activeBranchId
    manager._mainBranchId = d.mainBranchId
    manager._rootUuid = d.rootUuid

    return manager
  }

  /**
   * Walk the tree from a given node, collecting valid UUIDs for the active branch path.
   * At each node with multiple children, prefer children in the active branch.
   */
  private walkTree(nodeUuid: string, validUuids: Set<string>): void {
    const node = this.nodes.get(nodeUuid)
    if (!node) return

    validUuids.add(nodeUuid)

    if (node.childrenUuids.length === 0) return

    if (node.childrenUuids.length === 1) {
      // Only one child, follow it
      this.walkTree(node.childrenUuids[0]!, validUuids)
      return
    }

    // Multiple children: prefer child in active branch
    const activeBranchChild = node.childrenUuids.find(childUuid => {
      const childNode = this.nodes.get(childUuid)
      return childNode?.branchId === this._activeBranchId
    })

    if (activeBranchChild) {
      this.walkTree(activeBranchChild, validUuids)
    } else {
      // If no child is in the active branch, check if the active branch
      // descends from one of these children (via parent chain)
      // For now, prefer children in the branch that is an ancestor of the active branch
      const activeBranch = this.branches.get(this._activeBranchId)
      if (activeBranch && activeBranch.parentBranchId) {
        const parentBranchChild = node.childrenUuids.find(childUuid => {
          const childNode = this.nodes.get(childUuid)
          return childNode?.branchId === activeBranch.parentBranchId
        })
        if (parentBranchChild) {
          this.walkTree(parentBranchChild, validUuids)
          return
        }
      }

      // Fallback: follow first child (which is typically the main branch path)
      this.walkTree(node.childrenUuids[0]!, validUuids)
    }
  }

  /**
   * Find the leaf (deepest node with no children) of a given branch.
   */
  private findLeafOfBranch(branchId: BranchId): string | null {
    let leaf: string | null = null
    let maxDepth = -1

    for (const [uuid, node] of this.nodes) {
      if (node.branchId === branchId && node.depthInBranch >= maxDepth) {
        // Prefer nodes that are actual leaves (no children in this branch)
        const hasChildInBranch = node.childrenUuids.some(childUuid => {
          const child = this.nodes.get(childUuid)
          return child?.branchId === branchId
        })
        if (!hasChildInBranch || node.depthInBranch > maxDepth) {
          maxDepth = node.depthInBranch
          leaf = uuid
        }
      }
    }

    return leaf
  }
}
