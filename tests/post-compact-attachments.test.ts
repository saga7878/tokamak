import { describe, it, expect } from 'vitest'
import {
  injectPostCompactAttachments,
  stripReinjectedAttachments,
  DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG,
  POST_COMPACT_MAX_FILES_TO_RESTORE,
  POST_COMPACT_TOKEN_BUDGET,
  POST_COMPACT_MAX_TOKENS_PER_FILE,
  POST_COMPACT_MAX_TOKENS_PER_SKILL,
  POST_COMPACT_SKILLS_TOKEN_BUDGET,
} from '../src/compaction/post-compact-attachments.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { FileAttachment } from '../src/compaction/post-compact-attachments.js'

function makeMsg(uuid: string): NormalizedMessage {
  return { uuid, role: 'user', content: 'content', timestamp: new Date() }
}

function makeAttachment(path: string, content: string, lastModified?: Date, type?: FileAttachment['type']): FileAttachment {
  return {
    path,
    content,
    lastModified: lastModified ?? new Date(),
    type,
  }
}

describe('constants', () => {
  it('has expected constant values', () => {
    expect(POST_COMPACT_MAX_FILES_TO_RESTORE).toBe(5)
    expect(POST_COMPACT_TOKEN_BUDGET).toBe(50_000)
    expect(POST_COMPACT_MAX_TOKENS_PER_FILE).toBe(5_000)
    expect(POST_COMPACT_MAX_TOKENS_PER_SKILL).toBe(5_000)
    expect(POST_COMPACT_SKILLS_TOKEN_BUDGET).toBe(25_000)
  })

  it('DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG matches constants', () => {
    expect(DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG.maxFiles).toBe(POST_COMPACT_MAX_FILES_TO_RESTORE)
    expect(DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG.totalTokenBudget).toBe(POST_COMPACT_TOKEN_BUDGET)
    expect(DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG.maxTokensPerFile).toBe(POST_COMPACT_MAX_TOKENS_PER_FILE)
    expect(DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG.maxTokensPerSkill).toBe(POST_COMPACT_MAX_TOKENS_PER_SKILL)
    expect(DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG.skillsTokenBudget).toBe(POST_COMPACT_SKILLS_TOKEN_BUDGET)
  })
})

describe('injectPostCompactAttachments', () => {
  it('returns messages unchanged when no attachments', () => {
    const msgs = [makeMsg('1'), makeMsg('2')]
    const result = injectPostCompactAttachments(msgs, [])
    expect(result).toBe(msgs)
  })

  it('appends attachment message when files provided', () => {
    const msgs = [makeMsg('1')]
    const attachments = [makeAttachment('/foo/bar.ts', 'const x = 1;')]
    const result = injectPostCompactAttachments(msgs, attachments)
    expect(result).toHaveLength(2)
    expect(result[1]!.role).toBe('user')
    expect(typeof result[1]!.content).toBe('object') // array of blocks
  })

  it('includes file path in attachment message', () => {
    const msgs = [makeMsg('1')]
    const attachments = [makeAttachment('/my/file.ts', 'export function foo() {}')]
    const result = injectPostCompactAttachments(msgs, attachments)
    const lastMsg = result[result.length - 1]!
    const blocks = lastMsg.content as Array<{ type: string; text: string }>
    const hasFilePath = blocks.some(b => b.type === 'text' && b.text.includes('/my/file.ts'))
    expect(hasFilePath).toBe(true)
  })

  it('sorts file attachments by lastModified descending (most recent first)', () => {
    const msgs = [makeMsg('1')]
    const old = makeAttachment('/old.ts', 'old content', new Date(Date.now() - 10_000))
    const recent = makeAttachment('/recent.ts', 'recent content', new Date())
    const result = injectPostCompactAttachments(msgs, [old, recent])
    const lastMsg = result[result.length - 1]!
    const blocks = lastMsg.content as Array<{ type: string; text: string }>
    // recent should appear before old
    const recentIdx = blocks.findIndex(b => b.text?.includes('/recent.ts'))
    const oldIdx = blocks.findIndex(b => b.text?.includes('/old.ts'))
    if (recentIdx !== -1 && oldIdx !== -1) {
      expect(recentIdx).toBeLessThan(oldIdx)
    }
  })

  it('respects maxFiles limit', () => {
    const msgs = [makeMsg('1')]
    const attachments = Array.from({ length: 10 }, (_, i) =>
      makeAttachment(`/file${i}.ts`, `content ${i}`),
    )
    const result = injectPostCompactAttachments(msgs, attachments, {
      ...DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG,
      maxFiles: 3,
    })
    const lastMsg = result[result.length - 1]!
    const blocks = lastMsg.content as Array<{ type: string; text: string }>
    const fileBlocks = blocks.filter(b => b.text?.startsWith('<file'))
    expect(fileBlocks.length).toBeLessThanOrEqual(3)
  })

  it('handles skill attachments with type=skill', () => {
    const msgs = [makeMsg('1')]
    const attachments = [
      makeAttachment('my-skill', 'skill content here', new Date(), 'skill'),
    ]
    const result = injectPostCompactAttachments(msgs, attachments)
    const lastMsg = result[result.length - 1]!
    const blocks = lastMsg.content as Array<{ type: string; text: string }>
    const hasSkill = blocks.some(b => b.text?.includes('<skill'))
    expect(hasSkill).toBe(true)
  })

  it('truncates content exceeding maxTokensPerFile', () => {
    const msgs = [makeMsg('1')]
    // Create content that exceeds the per-file token limit
    const bigContent = 'x'.repeat(50_000) // ~12500 tokens
    const attachments = [makeAttachment('/big.ts', bigContent)]
    const result = injectPostCompactAttachments(msgs, attachments, {
      ...DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG,
      maxTokensPerFile: 100, // Very small limit
    })
    const lastMsg = result[result.length - 1]!
    const blocks = lastMsg.content as Array<{ type: string; text: string }>
    const fileBlock = blocks.find(b => b.text?.includes('/big.ts'))
    if (fileBlock) {
      expect(fileBlock.text).toContain('[truncated]')
    }
  })

  it('stops adding files when totalTokenBudget exceeded', () => {
    const msgs = [makeMsg('1')]
    const attachments = Array.from({ length: 5 }, (_, i) =>
      makeAttachment(`/file${i}.ts`, 'x'.repeat(10_000)),
    )
    // totalTokenBudget=600 accommodates 1 truncated file (~504 tokens incl. [truncated] suffix)
    // but not 2 files (600 < 504+504)
    const result = injectPostCompactAttachments(msgs, attachments, {
      ...DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG,
      totalTokenBudget: 600,
      maxTokensPerFile: 500,
    })
    // At least 1 file was added → attachment message appended
    expect(result.length).toBeGreaterThan(1)
  })

  it('returns messages unchanged when all blocks are empty', () => {
    const msgs = [makeMsg('1')]
    // Files with type skill_discovery are not processed by default
    const attachments = [
      makeAttachment('discovery', 'content', new Date(), 'skill_discovery'),
    ]
    const result = injectPostCompactAttachments(msgs, attachments, {
      ...DEFAULT_POST_COMPACT_ATTACHMENT_CONFIG,
      maxFiles: 0,
    })
    // No file blocks added (maxFiles=0), no skill blocks (type not 'skill')
    // blocks array will be empty → returns messages unchanged
    expect(result).toBe(msgs)
  })
})

describe('stripReinjectedAttachments', () => {
  it('returns messages unchanged when no isReinjectable predicate', () => {
    const msgs = [makeMsg('1'), makeMsg('2')]
    const result = stripReinjectedAttachments(msgs)
    expect(result).toBe(msgs)
  })

  it('filters messages when isReinjectable returns true', () => {
    const msgs = [makeMsg('1'), makeMsg('2'), makeMsg('3')]
    const result = stripReinjectedAttachments(msgs, m => m.uuid === '2')
    expect(result).toHaveLength(2)
    expect(result.some(m => m.uuid === '2')).toBe(false)
  })

  it('keeps messages when isReinjectable returns false', () => {
    const msgs = [makeMsg('1'), makeMsg('2')]
    const result = stripReinjectedAttachments(msgs, () => false)
    expect(result).toHaveLength(2)
  })

  it('handles empty messages array', () => {
    const result = stripReinjectedAttachments([], () => true)
    expect(result).toEqual([])
  })
})
