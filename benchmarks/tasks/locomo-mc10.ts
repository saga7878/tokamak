/**
 * LOCOMO-MC10 benchmark task loader.
 *
 * LOCOMO-MC10 is a multiple-choice variant of the LOCOMO long-conversation
 * memory benchmark (Percena/locomo-mc10 on HuggingFace). It contains 1986
 * questions across 10 LOCOMO conversations.
 *
 * The raw MC10 JSONL file is ~240MB because every question ships with a copy
 * of the full conversation under `haystack_*` fields. We stream the file and
 * rewrite a slim version (~1-2MB) that keeps only the question / choices /
 * answer / conversation-id fields, then reuse the pre-downloaded
 * `locomo10.json` conversation bundle as the actual context haystack.
 *
 * License note: CC-BY-NC-4.0 — do NOT commit the downloaded artifacts.
 */

import { createReadStream, createWriteStream, existsSync, readFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { Readable } from 'node:stream'

import type { NormalizedMessage } from '../../src/types/message.js'
import type { BenchmarkSample } from '../harness/types.js'

// ---------- Public types ----------

export type MC10QuestionType =
  | 'single_hop'
  | 'multi_hop'
  | 'temporal_reasoning'
  | 'open_domain'
  | 'adversarial'

export interface MC10Item {
  questionId: string
  questionType: MC10QuestionType
  question: string
  choices: string[]
  correctChoiceIndex: number
  correctAnswer: string
  /** "conv-26" etc — used to look up the source conversation */
  conversationId: string
}

export interface LocomoMC10BuildOptions {
  /** How many samples to generate (subsample from 1986 total) */
  sampleCount: number
  /** Stratify by question type: ensures balanced distribution across the 5 categories */
  stratifyByType?: boolean
  /** Deterministic seed */
  seed?: number
}

// ---------- Raw LOCOMO types (for JSON casts) ----------

type LocomoTurn = {
  speaker: string
  dia_id: string
  text: string
  blip_caption?: string
  img_url?: string
}

type LocomoQA = {
  question: string
  evidence: string[]
  category: 1 | 2 | 3 | 4 | 5
  answer?: string | number
  adversarial_answer?: string
}

type LocomoSample = {
  sample_id: string
  conversation: {
    speaker_a: string
    speaker_b: string
    [k: string]: unknown // session_N, session_N_date_time
  }
  qa: LocomoQA[]
  event_summary?: unknown
  observation?: unknown
  session_summary?: unknown
}

// ---------- Raw MC10 record shape (one JSONL line) ----------

type RawMC10Record = {
  question_id: string
  question: string
  question_type: string
  answer: string
  correct_choice_index: number
  num_choices: number
  num_sessions: number
  choices: string[]
  // heavy fields we strip:
  haystack_sessions?: unknown
  haystack_session_summaries?: unknown
  haystack_session_datetimes?: unknown
  haystack_session_ids?: unknown
}

// ---------- Paths ----------

/**
 * MC10 下载源——默认走官方 huggingface.co，但允许通过环境变量 HF_ENDPOINT
 * 切换到镜像（如中国大陆常用的 https://hf-mirror.com）。
 */
function mc10Url(): string {
  const endpoint = process.env['HF_ENDPOINT'] ?? 'https://huggingface.co'
  return `${endpoint}/datasets/Percena/locomo-mc10/resolve/main/data/locomo_mc10.json`
}

function dataDir(): string {
  return resolve(process.cwd(), 'benchmarks/data')
}

function rawMC10Path(): string {
  return resolve(dataDir(), 'locomo_mc10.jsonl')
}

function slimMC10Path(): string {
  return resolve(dataDir(), 'locomo_mc10_slim.jsonl')
}

function locomo10Path(): string {
  return resolve(dataDir(), 'locomo10.json')
}

// ---------- Deterministic RNG ----------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ---------- Download + slim ----------

/**
 * Download the MC10 JSONL file (if missing) and stream-rewrite a slim version
 * that drops the huge `haystack_*` fields. Idempotent: both steps are skipped
 * if their outputs already exist.
 */
export async function downloadMC10Slim(): Promise<void> {
  const slimPath = slimMC10Path()
  if (existsSync(slimPath)) {
    // eslint-disable-next-line no-console
    console.log(`[locomo-mc10] slim file already exists: ${slimPath}`)
    return
  }

  await mkdir(dataDir(), { recursive: true })

  const rawPath = rawMC10Path()
  if (!existsSync(rawPath)) {
    const url = mc10Url()
    // eslint-disable-next-line no-console
    console.log(`[locomo-mc10] downloading ${url} -> ${rawPath}`)
    await downloadToFile(url, rawPath)
  } else {
    // eslint-disable-next-line no-console
    console.log(`[locomo-mc10] raw file already present: ${rawPath}`)
  }

  await rewriteSlim(rawPath, slimPath)
}

async function downloadToFile(url: string, destPath: string): Promise<void> {
  const res = await fetch(url)
  if (!res.ok || res.body === null) {
    throw new Error(`[locomo-mc10] download failed: ${res.status} ${res.statusText}`)
  }

  const totalHeader = res.headers.get('content-length')
  const total = totalHeader !== null ? Number(totalHeader) : 0

  const out = createWriteStream(destPath)
  // Node's fetch returns a web ReadableStream; convert to Node Readable.
  const nodeStream = Readable.fromWeb(
    res.body as unknown as import('node:stream/web').ReadableStream,
  )

  let bytes = 0
  let lastLog = 0
  nodeStream.on('data', (chunk: Buffer) => {
    bytes += chunk.length
    if (bytes - lastLog > 10 * 1024 * 1024) {
      lastLog = bytes
      const mb = (bytes / (1024 * 1024)).toFixed(1)
      const pct = total > 0 ? ` (${((bytes / total) * 100).toFixed(1)}%)` : ''
      // eslint-disable-next-line no-console
      console.log(`[locomo-mc10] downloaded ${mb} MB${pct}`)
    }
  })

  await new Promise<void>((res2, rej2) => {
    nodeStream.pipe(out)
    out.on('finish', () => res2())
    out.on('error', rej2)
    nodeStream.on('error', rej2)
  })

  // eslint-disable-next-line no-console
  console.log(`[locomo-mc10] download complete: ${(bytes / (1024 * 1024)).toFixed(1)} MB`)
}

async function rewriteSlim(rawPath: string, slimPath: string): Promise<void> {
  // eslint-disable-next-line no-console
  console.log(`[locomo-mc10] streaming slim rewrite: ${rawPath} -> ${slimPath}`)

  const input = createReadStream(rawPath, { encoding: 'utf8' })
  const rl = createInterface({ input, crlfDelay: Infinity })
  const out = createWriteStream(slimPath, { encoding: 'utf8' })

  let count = 0
  let skipped = 0

  for await (const rawLine of rl) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    let rec: RawMC10Record
    try {
      rec = JSON.parse(line) as RawMC10Record
    } catch {
      skipped += 1
      continue
    }

    const slim = {
      question_id: rec.question_id,
      question_type: rec.question_type,
      question: rec.question,
      choices: rec.choices,
      correct_choice_index: rec.correct_choice_index,
      answer: rec.answer,
    }
    out.write(`${JSON.stringify(slim)}\n`)
    count += 1
    if (count % 200 === 0) {
      // eslint-disable-next-line no-console
      console.log(`[locomo-mc10] processed ${count} questions`)
    }
  }

  await new Promise<void>((res2, rej2) => {
    out.end(() => res2())
    out.on('error', rej2)
  })

  // eslint-disable-next-line no-console
  console.log(
    `[locomo-mc10] slim rewrite done: ${count} questions written, ${skipped} skipped`,
  )
}

// ---------- Load slim ----------

const ALLOWED_TYPES: ReadonlySet<MC10QuestionType> = new Set<MC10QuestionType>([
  'single_hop',
  'multi_hop',
  'temporal_reasoning',
  'open_domain',
  'adversarial',
])

function normalizeQuestionType(raw: string): MC10QuestionType {
  if ((ALLOWED_TYPES as Set<string>).has(raw)) return raw as MC10QuestionType
  // Fall back to open_domain so we don't hard-crash on an unknown label.
  return 'open_domain'
}

/** Extract "conv-N" prefix from a question id like "conv-26_q0". */
function conversationIdFromQuestionId(questionId: string): string {
  const idx = questionId.lastIndexOf('_q')
  return idx >= 0 ? questionId.slice(0, idx) : questionId
}

/**
 * Read the slim JSONL file and parse into MC10Item[]. This file is small
 * (~1-2MB) so reading synchronously in one shot is fine.
 */
export function loadMC10Slim(): MC10Item[] {
  const path = slimMC10Path()
  if (!existsSync(path)) {
    throw new Error(
      `[locomo-mc10] slim file missing at ${path}. Run downloadMC10Slim() first.`,
    )
  }
  const text = readFileSync(path, 'utf8')
  const items: MC10Item[] = []
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    if (line.length === 0) continue
    const rec = JSON.parse(line) as Partial<RawMC10Record>
    if (
      typeof rec.question_id !== 'string' ||
      typeof rec.question !== 'string' ||
      !Array.isArray(rec.choices) ||
      typeof rec.correct_choice_index !== 'number' ||
      typeof rec.answer !== 'string' ||
      typeof rec.question_type !== 'string'
    ) {
      continue
    }
    items.push({
      questionId: rec.question_id,
      questionType: normalizeQuestionType(rec.question_type),
      question: rec.question,
      choices: rec.choices,
      correctChoiceIndex: rec.correct_choice_index,
      correctAnswer: rec.answer,
      conversationId: conversationIdFromQuestionId(rec.question_id),
    })
  }
  return items
}

// ---------- Conversation flattening ----------

function parseSessionDate(raw: unknown): Date {
  if (typeof raw !== 'string' || raw.length === 0) return new Date()
  const d = new Date(raw)
  if (!Number.isNaN(d.getTime())) return d
  return new Date()
}

/** Collect session keys in numeric order: session_1, session_2, ... */
function orderedSessionKeys(convo: Record<string, unknown>): string[] {
  const keys: { key: string; n: number }[] = []
  for (const k of Object.keys(convo)) {
    const m = /^session_(\d+)$/.exec(k)
    if (m !== null && m[1] !== undefined) {
      keys.push({ key: k, n: Number(m[1]) })
    }
  }
  keys.sort((a, b) => a.n - b.n)
  return keys.map((x) => x.key)
}

function flattenConversation(sample: LocomoSample): NormalizedMessage[] {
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

// ---------- Conversation index ----------

function loadConversationIndex(): Map<string, LocomoSample> {
  const path = locomo10Path()
  if (!existsSync(path)) {
    throw new Error(
      `[locomo-mc10] conversation bundle missing at ${path}. ` +
        `Run the LOCOMO download script (benchmarks/data/download-locomo.ts) first.`,
    )
  }
  const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown
  if (!Array.isArray(raw)) {
    throw new Error(`[locomo-mc10] expected ${path} to be a JSON array of samples`)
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

// ---------- Sampling ----------

function shuffleInPlace<T>(arr: T[], rand: () => number): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    const a = arr[i]
    const b = arr[j]
    if (a === undefined || b === undefined) continue
    arr[i] = b
    arr[j] = a
  }
}

function stratifiedPick(
  items: MC10Item[],
  n: number,
  rand: () => number,
): MC10Item[] {
  const byType = new Map<MC10QuestionType, MC10Item[]>()
  for (const it of items) {
    const bucket = byType.get(it.questionType)
    if (bucket === undefined) byType.set(it.questionType, [it])
    else bucket.push(it)
  }
  for (const bucket of byType.values()) shuffleInPlace(bucket, rand)

  const types = Array.from(byType.keys())
  const out: MC10Item[] = []
  let idx = 0
  // Round-robin draw from each bucket until we have n (or buckets are exhausted).
  while (out.length < n) {
    let progressed = false
    for (let t = 0; t < types.length && out.length < n; t++) {
      const key = types[(t + idx) % types.length]
      if (key === undefined) continue
      const bucket = byType.get(key)
      if (bucket === undefined || bucket.length === 0) continue
      const next = bucket.pop()
      if (next !== undefined) {
        out.push(next)
        progressed = true
      }
    }
    if (!progressed) break
    idx += 1
  }
  return out
}

// ---------- Public builder ----------

/**
 * Build BenchmarkSamples by joining MC10 questions with their source
 * conversations from `benchmarks/data/locomo10.json`.
 *
 * - `id` = question_id (e.g. "conv-26_q0")
 * - `messages` = the full LOCOMO conversation flattened in session order
 * - `expected` = `correctChoiceIndex.toString()` — the runner builds the
 *   multiple-choice prompt and grades the selected letter
 * - `meta` = { questionType, question, choices, correctAnswer }
 */
export function buildLocomoMC10Samples(opts: LocomoMC10BuildOptions): BenchmarkSample[] {
  const rand = mulberry32(opts.seed ?? 42)
  const all = loadMC10Slim()
  if (all.length === 0) {
    throw new Error('[locomo-mc10] slim file contained zero usable questions')
  }

  let picked: MC10Item[]
  if (opts.stratifyByType === true) {
    picked = stratifiedPick(all, opts.sampleCount, rand)
  } else {
    const shuffled = all.slice()
    shuffleInPlace(shuffled, rand)
    picked = shuffled.slice(0, opts.sampleCount)
  }

  const convoIndex = loadConversationIndex()
  const flattenedCache = new Map<string, NormalizedMessage[]>()

  const samples: BenchmarkSample[] = []
  for (const item of picked) {
    const convo = convoIndex.get(item.conversationId)
    if (convo === undefined) {
      // Skip orphan questions rather than crashing the whole build.
      continue
    }

    let messages = flattenedCache.get(item.conversationId)
    if (messages === undefined) {
      messages = flattenConversation(convo)
      flattenedCache.set(item.conversationId, messages)
    }

    samples.push({
      id: item.questionId,
      messages,
      expected: item.correctChoiceIndex.toString(),
      meta: {
        questionType: item.questionType,
        question: item.question,
        choices: item.choices,
        correctAnswer: item.correctAnswer,
        conversationId: item.conversationId,
      },
    })
  }

  return samples
}
