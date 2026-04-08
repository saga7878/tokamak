import type { NormalizedMessage } from '../types/message.js'
import type { CompactionResult } from '../types/compaction.js'

/**
 * 压缩 Hook 上下文信息。
 */
export type CompactHookContext = {
  /** 压缩触发方式 */
  trigger: 'auto' | 'manual'
  /** 当前消息数量 */
  messageCount: number
  /** 当前 session 标识 */
  sessionKey: string
}

/**
 * Pre-compact Hook：在压缩执行之前调用。
 * 返回修改后的消息列表（可用于在压缩前剥离附件等）。
 * 返回 null 表示取消本次压缩。
 */
export type PreCompactHook = (
  messages: NormalizedMessage[],
  ctx: CompactHookContext,
) => Promise<NormalizedMessage[] | null> | NormalizedMessage[] | null

/**
 * Post-compact Hook：在压缩完成之后、文件重注入之前调用。
 * 可用于注入额外上下文（如 skill 内容）或记录日志。
 * 返回修改后的消息列表。
 */
export type PostCompactHook = (
  messages: NormalizedMessage[],
  result: CompactionResult,
  ctx: CompactHookContext,
) => Promise<NormalizedMessage[]> | NormalizedMessage[]

/**
 * 管理压缩 hooks 的注册与执行。
 *
 * 来自 Claude Code：
 *   - Pre-compact hooks: stripReinjectedAttachments (移除 skill 附件)
 *   - Post-compact hooks: skill 重注入、tool discovery 保存等
 */
export class CompactHookManager {
  private preHooks: Array<{ name: string; fn: PreCompactHook }> = []
  private postHooks: Array<{ name: string; fn: PostCompactHook }> = []

  /** 注册 pre-compact hook */
  registerPre(name: string, fn: PreCompactHook): void {
    this.preHooks.push({ name, fn })
  }

  /** 注册 post-compact hook */
  registerPost(name: string, fn: PostCompactHook): void {
    this.postHooks.push({ name, fn })
  }

  /** 移除指定名称的 hook */
  unregister(name: string): void {
    this.preHooks = this.preHooks.filter(h => h.name !== name)
    this.postHooks = this.postHooks.filter(h => h.name !== name)
  }

  /**
   * 执行所有 pre-compact hooks。
   * 按注册顺序依次执行，任一返回 null 则取消压缩。
   */
  async runPreHooks(
    messages: NormalizedMessage[],
    ctx: CompactHookContext,
  ): Promise<{ messages: NormalizedMessage[]; cancelled: boolean }> {
    let current = messages
    for (const { fn } of this.preHooks) {
      const result = await fn(current, ctx)
      if (result === null) {
        return { messages: current, cancelled: true }
      }
      current = result
    }
    return { messages: current, cancelled: false }
  }

  /**
   * 执行所有 post-compact hooks。
   * 按注册顺序依次执行。
   */
  async runPostHooks(
    messages: NormalizedMessage[],
    result: CompactionResult,
    ctx: CompactHookContext,
  ): Promise<NormalizedMessage[]> {
    let current = messages
    for (const { fn } of this.postHooks) {
      current = await fn(current, result, ctx)
    }
    return current
  }

  /** 获取已注册的 hook 名称 */
  getRegistered(): { pre: string[]; post: string[] } {
    return {
      pre: this.preHooks.map(h => h.name),
      post: this.postHooks.map(h => h.name),
    }
  }

  /** 清除所有 hooks */
  clear(): void {
    this.preHooks = []
    this.postHooks = []
  }
}
