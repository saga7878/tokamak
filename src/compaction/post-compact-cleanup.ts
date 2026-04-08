/**
 * Post-compact 状态清理链。
 *
 * 来自 Claude Code postCompactCleanup.ts：压缩后需要清理/重置各种缓存状态，
 * 防止压缩前的过期数据干扰后续推理。
 *
 * 作为库，我们提供一个可注册清理回调的机制，由调用方注册具体的清理逻辑。
 * 内置的清理（如 microcompact 状态重置）由 ContextWindowManager 自动执行。
 */

export type CleanupContext = {
  /** 本次压缩的类型 */
  compactionType: string
  /** 是否为主线程压缩（非子 agent） */
  isMainThread: boolean
  /** session 标识 */
  sessionKey: string
}

export type CleanupCallback = (ctx: CleanupContext) => void | Promise<void>

/**
 * 管理 post-compact 清理回调的注册与执行。
 *
 * 对应 Claude Code 的清理项：
 *   - resetMicrocompactState()       → 内置
 *   - getUserContext.cache.clear()    → 由调用方注册
 *   - clearSystemPromptSections()    → 由调用方注册
 *   - clearClassifierApprovals()     → 由调用方注册
 *   - clearSpeculativeChecks()       → 由调用方注册
 *   - sweepFileContentCache()        → 由调用方注册
 *   - clearSessionMessagesCache()    → 由调用方注册
 */
export class PostCompactCleanupChain {
  private callbacks: Array<{ name: string; fn: CleanupCallback }> = []

  /**
   * 注册一个清理回调。
   * @param name 回调名称（用于调试和日志）
   * @param fn 清理函数
   */
  register(name: string, fn: CleanupCallback): void {
    this.callbacks.push({ name, fn })
  }

  /**
   * 移除指定名称的清理回调。
   */
  unregister(name: string): void {
    this.callbacks = this.callbacks.filter(cb => cb.name !== name)
  }

  /**
   * 执行所有已注册的清理回调。
   * 每个回调独立执行，单个失败不影响其他回调。
   * 返回失败的回调名称列表（空数组表示全部成功）。
   */
  async run(ctx: CleanupContext): Promise<string[]> {
    const failures: string[] = []

    for (const { name, fn } of this.callbacks) {
      try {
        await fn(ctx)
      } catch {
        failures.push(name)
      }
    }

    return failures
  }

  /** 获取已注册回调的名称列表 */
  getRegistered(): string[] {
    return this.callbacks.map(cb => cb.name)
  }

  /** 清除所有已注册的回调 */
  clear(): void {
    this.callbacks = []
  }
}
