export type BranchId = string

export type ConversationTreeNode = {
  messageUuid: string
  parentUuid: string | null
  childrenUuids: string[]
  branchId: BranchId
  depthInBranch: number
}

export type BranchMetadata = {
  id: BranchId
  pivotMessageUuid: string
  parentBranchId: BranchId | null
  creationReason?: string | undefined
  createdAt: Date
  messageCount: number
  hasCompactionState: boolean
}

export type BranchCompactionState = {
  branchId: BranchId
  lastCompactSummaryUuid: string | null
  lastCompactTokenCount: number
  compactionCount: number
}
