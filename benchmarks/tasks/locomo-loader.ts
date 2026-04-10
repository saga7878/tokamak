/**
 * 共享的 LOCOMO 数据加载和 conversation flattening 逻辑——
 * 被 `locomo-mc10.ts` 和 `locomo-freetext.ts` 共用。
 *
 * 数据来源：snap-research/locomo GitHub（CC-BY-NC-4.0，不要提交 data 文件）。
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { NormalizedMessage } from '../../src/types/message.js'

// ── LOCOMO 原始数据类型 ─────────────────────────────────────────

export type LocomoTurn = {
  speaker: string
  dia_id: string
  text: string
  blip_caption?: string
  img_url?: string
}

export type LocomoQA = {
  question: string
  evidence: string[]
  category: 1 | 2 | 3 | 4 | 5
  answer?: string | number
  adversarial_answer?: string
}

export type LocomoSample = {
  sample_id: string
  conversation: {
    speaker_a: string
    speaker_b: string
    [k: string]: unknown // session_N / session_N_date_time
  }
  qa: LocomoQA[]
  event_summary?: unknown
  observation?: unknown
  session_summary?: unknown
}

/**
 * Mem0 的 prompts.py 定义的 category ↔ 名字映射。
 *   1 = multi_hop
 *   2 = temporal_reasoning
 *   3 = open_domain
 *   4 = single_hop
 *   5 = adversarial (unanswerable)
 */
export type LocomoCategoryName =
  | 'multi_hop'
  | 'temporal_reasoning'
  | 'open_domain'
  | 'single_hop'
  | 'adversarial'

export function categoryName(cat: LocomoQA['category']): LocomoCategoryName {
  switch (cat) {
    case 1:
      return 'multi_hop'
    case 2:
      return 'temporal_reasoning'
    case 3:
      return 'open_domain'
    case 4:
      return 'single_hop'
    case 5:
      return 'adversarial'
  }
}

// ── 路径 ────────────────────────────────────────────────────────

export function locomo10Path(): string {
  return resolve(process.cwd(), 'benchmarks/data/locomo10.json')
}

// ── 加载 ────────────────────────────────────────────────────────

/**
 * 从 benchmarks/data/locomo10.json 加载并索引所有 LOCOMO 样本。
 * key = sample_id (如 "conv-26")
 */
export function loadConversationIndex(): Map<string, LocomoSample> {
  const path = locomo10Path()
  if (!existsSync(path)) {
    throw new Error(
      `[locomo] conversation bundle missing at ${path}. ` +
        `Run: pnpm exec tsx benchmarks/data/download-locomo.ts`,
    )
  }
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown
  if (!Array.isArray(raw)) {
    throw new Error(`[locomo] expected ${path} to be a JSON array of samples`)
  }
  const index = new Map<string, LocomoSample>()
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue
    const s = entry as Partial<LocomoSample>
    if (typeof s.sample_id !== 'string' || s.conversation === undefined) continue
    index.set(s.sample_id, entry as LocomoSample)
  }
  return index
}

// ── Conversation 扁平化 ─────────────────────────────────────────

function parseSessionDate(raw: unknown): Date {
  if (typeof raw !== 'string' || raw.length === 0) return new Date()
  const d = new Date(raw)
  if (!Number.isNaN(d.getTime())) return d
  return new Date()
}

const SESSION_KEY_PREFIX = 'session_'
const DIGIT_ONLY = /^\d+$/

/** 按数字顺序返回 session_N 这样的 key */
function orderedSessionKeys(convo: Record<string, unknown>): string[] {
  const keys: { key: string; n: number }[] = []
  for (const k of Object.keys(convo)) {
    if (!k.startsWith(SESSION_KEY_PREFIX)) continue
    const rest = k.slice(SESSION_KEY_PREFIX.length)
    if (!DIGIT_ONLY.test(rest)) continue
    keys.push({ key: k, n: Number(rest) })
  }
  keys.sort((a, b) => a.n - b.n)
  return keys.map((x) => x.key)
}

/** 把 LOCOMO 的 sessions 打平成 NormalizedMessage 序列 */
export function flattenConversation(sample: LocomoSample): NormalizedMessage[] {
  const messages: NormalizedMessage[] = []
  const convo = sample.conversation as Record<string, unknown> & {
    speaker_a: string
    speaker_b: string
  }
  const speakerA = convo.speaker_a
  const sessionKeys = orderedSessionKeys(convo)

  let counter = 0
  for (const sessionKey of sessionKeys) {
    const turns = convo[sessionKey]
    if (!Array.isArray(turns)) continue
    const dateRaw = convo[`${sessionKey}_date_time`]
    const ts = parseSessionDate(dateRaw)

    for (const rawTurn of turns) {
      if (rawTurn === null || typeof rawTurn !== 'object') continue
      const turn = rawTurn as Partial<LocomoTurn>
      const speaker = typeof turn.speaker === 'string' ? turn.speaker : 'unknown'
      const textField = typeof turn.text === 'string' ? turn.text : ''
      const caption = typeof turn.blip_caption === 'string' ? turn.blip_caption : ''
      const body = textField.length > 0 ? textField : caption
      if (body.length === 0) continue

      const content = `[${speaker}]: ${body}`
      const dia =
        typeof turn.dia_id === 'string' && turn.dia_id.length > 0
          ? turn.dia_id
          : `${sample.sample_id}-${sessionKey}-${counter}`

      messages.push({
        uuid: dia,
        role: speaker === speakerA ? 'user' : 'assistant',
        content,
        timestamp: ts,
      })
      counter += 1
    }
  }

  return messages
}

// ── 确定性 RNG ──────────────────────────────────────────────────

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffleInPlace<T>(arr: T[], rand: () => number): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const a = arr[i]
    const b = arr[j]
    if (a === undefined || b === undefined) continue
    arr[i] = b
    arr[j] = a
  }
}
