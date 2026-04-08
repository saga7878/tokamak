/**
 * 压缩会话状态注册表。
 *
 * 统一管理每个 session 的：
 *   - 连续压缩失败计数（熔断器）
 *   - 自上次压缩以来的轮次数（recompaction 诊断）
 *   - 上次压缩的轮次 ID
 */

export type SessionState = {
  consecutiveFailures: number
  turnsSinceCompact: number
  lastCompactTurnId: string | undefined
}

function createDefaultState(): SessionState {
  return {
    consecutiveFailures: 0,
    turnsSinceCompact: 0,
    lastCompactTurnId: undefined,
  }
}

export class CompactionSessionRegistry {
  private sessions = new Map<string, SessionState>()

  /** 获取或创建会话状态 */
  get(sessionKey: string): SessionState {
    let state = this.sessions.get(sessionKey)
    if (!state) {
      state = createDefaultState()
      this.sessions.set(sessionKey, state)
    }
    return state
  }

  /** 记录一次压缩失败，返回新的失败计数 */
  recordFailure(sessionKey: string): number {
    const state = this.get(sessionKey)
    state.consecutiveFailures++
    return state.consecutiveFailures
  }

  /** 重置失败计数 */
  resetFailures(sessionKey: string): void {
    this.get(sessionKey).consecutiveFailures = 0
  }

  /** 获取连续失败次数 */
  getConsecutiveFailures(sessionKey: string): number {
    return this.sessions.get(sessionKey)?.consecutiveFailures ?? 0
  }

  /** 递增 API 轮次计数 */
  incrementTurns(sessionKey: string): void {
    this.get(sessionKey).turnsSinceCompact++
  }

  /** 获取自上次压缩以来的轮次数 */
  getTurnsSinceCompact(sessionKey: string): number {
    return this.sessions.get(sessionKey)?.turnsSinceCompact ?? 0
  }

  /** 记录一次压缩完成：重置轮次计数并设置轮次 ID */
  recordCompaction(sessionKey: string, turnId: string): void {
    const state = this.get(sessionKey)
    state.turnsSinceCompact = 0
    state.lastCompactTurnId = turnId
  }

  /** 获取上次压缩的轮次 ID */
  getLastCompactTurnId(sessionKey: string): string | undefined {
    return this.sessions.get(sessionKey)?.lastCompactTurnId
  }

  /** 清除会话所有状态 */
  clearSession(sessionKey: string): void {
    this.sessions.delete(sessionKey)
  }
}
