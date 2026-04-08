# Compact Prompt Strategy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make compact prompt construction pluggable via a `CompactPromptStrategy` interface with two built-in strategies (Claude byte-equal wrapper + OpenAI-tuned variant), so `OpenAIAdapter` and custom adapters can feed their LLM a vendor-appropriate prompt without forking the library.

**Architecture:** A new `CompactPromptStrategy` interface lives in `src/types/compaction.ts`; concrete instances live under `src/compaction/full/`. Low-level compact functions (`fullCompact` / `partialCompact` / `incrementalCompact`) resolve the strategy via a 4-level chain: per-call options → coordinator config → adapter default → hardcoded Claude fallback. `CompactionCoordinatorConfig` exposes a single top-level `promptStrategy` slot with a type-level `Omit` guard preventing nested dual-writes. `OpenAIAdapter` overrides the getter to return the OpenAI strategy. All existing public APIs and behavior for Claude users remain byte-equal.

**Tech Stack:** TypeScript 5.9 strict mode, ESM, Node ≥18, vitest, pnpm. Anthropic / OpenAI SDKs are optional peer deps.

**Spec reference:** [docs/superpowers/specs/2026-04-08-compact-prompt-strategy-design.md](../specs/2026-04-08-compact-prompt-strategy-design.md)

---

## File Structure

### New files

| Path | Responsibility |
| --- | --- |
| `src/compaction/full/prompt-strategy.ts` | Exports `claudeCompactPromptStrategy` and the shared `joinInstructions` helper. Thin wrapper over existing `buildCompactPrompt` / `buildPartialCompactPrompt` / `buildIncrementalCompactPrompt`. |
| `src/compaction/full/prompt-strategy-openai.ts` | Exports `openaiCompactPromptStrategy` plus its private OpenAI-tuned template constants. Isolated file so `prompt-strategy.ts` does not bloat. |
| `tests/prompt-strategy.test.ts` | Claude byte-equality tests + OpenAI acceptance checklist tests (§3.2 of spec). |
| `tests/compactor-prompt-resolution.test.ts` | Low-level resolution chain tests for `fullCompact` / `partialCompact` / `incrementalCompact`, using `describe.each` to share the structure. |

### Modified files

| Path | Change |
| --- | --- |
| `src/types/compaction.ts` | Add `CompactPromptStrategy`, `CompactPromptOptions`, `IncrementalCompactPromptOptions` interfaces. Add optional `promptStrategy?` to `PartialCompactOptions`. |
| `src/types/adapter.ts` | Add optional `compactPromptStrategy` getter to `BaseLLMAdapter` with default `undefined`. |
| `src/compaction/full/compactor.ts` | Add `promptStrategy?` to `FullCompactOptions`. Replace direct `buildCompactPrompt` / `buildPartialCompactPrompt` calls with 3-level strategy resolution + `strategy.buildFull(...)` / `strategy.buildPartial(...)`. |
| `src/compaction/full/incremental-compactor.ts` | Add `promptStrategy?` to `IncrementalCompactOptions`. Replace direct `buildIncrementalCompactPrompt` call with 3-level resolution + `strategy.buildIncremental(...)`. |
| `src/compaction/index.ts` | Add top-level `promptStrategy?` to `CompactionCoordinatorConfig`. Tighten `fullCompact` sub-config type to `Omit<FullCompactOptions, 'trigger' \| 'promptStrategy'>`. Merge `this.config.promptStrategy` into `fullCompact` / `incrementalCompact` / `tryPartialCompact` call sites (per-call override wins in partial). |
| `src/middleware/context-manager.ts` | **No code change**. `ContextManagerConfig.compaction` already forwards via spread at line 138 — adding `promptStrategy` to `CompactionCoordinatorConfig` makes it flow through automatically. Verify with e2e test. |
| `src/adapters/openai.ts` | Override `compactPromptStrategy` getter to return `openaiCompactPromptStrategy`. ~6 line diff. |
| `src/adapters/anthropic.ts` | **No change.** Inherits `undefined` default; resolution chain falls back to Claude strategy. |
| `src/index.ts` | Export new types and the two built-in strategies. |
| `tests/adapters.test.ts` | Add 2 tests: `OpenAIAdapter.compactPromptStrategy === openaiCompactPromptStrategy`; `AnthropicAdapter.compactPromptStrategy === undefined`. |
| `tests/compaction-coordinator.test.ts` | Add 4 tests: top-level config injects strategy into full / incremental call sites; `tryPartialCompact` uses coordinator default when per-call absent; `tryPartialCompact` respects per-call override. |
| `tests/context-manager.test.ts` | Add 1 test: `manager.partialCompact()` e2e proves manual path honors `compaction.promptStrategy`. |
| `tests/index.test.ts` | Verify new exports (`CompactPromptStrategy` type, `claudeCompactPromptStrategy`, `openaiCompactPromptStrategy`). |
| `README.md` | Add feature bullet + custom adapter `compactPromptStrategy` override example. |

### Not touched (explicitly)

- `src/compaction/full/prompt-builder.ts` — legacy functions and all Claude constants stay exactly as-is.
- `src/compaction/full/summary-formatter.ts` — both strategies output the same `<analysis>` + `<summary>` format.
- `src/compaction/session-memory/` and `src/compaction/micro/` — do not call the LLM.
- `src/compaction/reactive-compact.ts` — falls through to `fullCompact`, automatically benefits.
- All existing tests — must pass unmodified. If any existing test fails, STOP and reassess.

---

## Task 1: Define `CompactPromptStrategy` interface and options in `src/types/compaction.ts`

**Files:**

- Modify: `src/types/compaction.ts`
- Test: `tests/prompt-strategy.test.ts` (new file, used here for compile-only type smoke test)

- [ ] **Step 1: Create the test file with a compile-only type smoke test**

Create `tests/prompt-strategy.test.ts` with this exact content:

```typescript
import { describe, it, expect } from 'vitest'
import type {
  CompactPromptStrategy,
  CompactPromptOptions,
  IncrementalCompactPromptOptions,
} from '../src/types/compaction.js'

describe('CompactPromptStrategy interface shape', () => {
  it('allows a minimal concrete implementation to satisfy the interface', () => {
    const stub: CompactPromptStrategy = {
      name: 'stub',
      buildFull: (_opts: CompactPromptOptions) => 'FULL',
      buildPartial: (_opts: CompactPromptOptions) => 'PARTIAL',
      buildIncremental: (_opts: IncrementalCompactPromptOptions) => `INC:${_opts.previousSummary}`,
    }
    expect(stub.buildFull({})).toBe('FULL')
    expect(stub.buildPartial({})).toBe('PARTIAL')
    expect(stub.buildIncremental({ previousSummary: 'prev' })).toBe('INC:prev')
  })
})
```

- [ ] **Step 2: Run the test and verify it fails with "module not found" or type errors**

Run: `pnpm vitest run tests/prompt-strategy.test.ts`

Expected: FAIL — TypeScript error, `CompactPromptStrategy` / `CompactPromptOptions` / `IncrementalCompactPromptOptions` do not exist in `src/types/compaction.ts`.

- [ ] **Step 3: Add the interface definitions to `src/types/compaction.ts`**

At the end of `src/types/compaction.ts` (after the existing `DEFAULT_MICROCOMPACT_CONFIG` export), append:

```typescript
// ── Compact prompt strategy (pluggable prompt builders) ────────────────────────

/**
 * Options passed to a compact prompt strategy when building full or partial prompts.
 * `dedupAnnotation` is pre-rendered by the caller via `buildDedupAnnotation()`;
 * strategies decide how to embed it into their specific format.
 */
export interface CompactPromptOptions {
  customInstructions?: string
  dedupAnnotation?: string
}

/** Options for incremental compact prompts — adds the previous summary to merge into. */
export interface IncrementalCompactPromptOptions extends CompactPromptOptions {
  previousSummary: string
}

/**
 * A pluggable compact prompt strategy. Built-in implementations:
 *   - `claudeCompactPromptStrategy` — byte-equal wrapper over the legacy Claude prompt
 *   - `openaiCompactPromptStrategy` — Markdown-scaffolded variant for GPT-family models
 *
 * External callers may implement this interface to customize prompt construction
 * without forking the library. The strategy is selected via a 4-level resolution
 * chain: per-call options → coordinator config → adapter default → Claude fallback.
 *
 * `name` is used only for telemetry / debugging; it does not drive routing.
 */
export interface CompactPromptStrategy {
  readonly name: string
  buildFull(opts: CompactPromptOptions): string
  buildPartial(opts: CompactPromptOptions): string
  buildIncremental(opts: IncrementalCompactPromptOptions): string
}
```

Also add the optional `promptStrategy` field to `PartialCompactOptions`. Find the existing `export type PartialCompactOptions = { ... }` block (around line 170) and add the field:

```typescript
export type PartialCompactOptions = {
  direction: PartialCompactionDirection
  pivotIndex: number
  trigger?: CompactionTrigger
  customInstructions?: string
  model?: string
  /** Optional compact prompt strategy override (per-call). Wins over coordinator default. */
  promptStrategy?: CompactPromptStrategy
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm vitest run tests/prompt-strategy.test.ts`

Expected: PASS (1 test).

- [ ] **Step 5: Run typecheck to confirm no regressions**

Run: `pnpm typecheck`

Expected: PASS, no errors.

- [ ] **Step 6: Commit**

```bash
git add src/types/compaction.ts tests/prompt-strategy.test.ts
git commit -m "feat(types): add CompactPromptStrategy interface and option types"
```

---

## Task 2: Add `compactPromptStrategy` getter to `BaseLLMAdapter`

**Files:**

- Modify: `src/types/adapter.ts`
- Test: `tests/adapters.test.ts` (extend existing)

- [ ] **Step 1: Write the failing test**

Open `tests/adapters.test.ts`. Add this test at the end of the file (inside a new `describe` block if the file uses describes, otherwise top-level):

```typescript
import { BaseLLMAdapter } from '../src/types/adapter.js'
import type { NormalizedMessage } from '../src/types/message.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { GenerateSummaryOptions, TokenCountResult } from '../src/types/adapter.js'

describe('BaseLLMAdapter.compactPromptStrategy', () => {
  class StubAdapter extends BaseLLMAdapter {
    normalizeMessage(raw: unknown): NormalizedMessage {
      return raw as NormalizedMessage
    }
    denormalizeMessages(m: NormalizedMessage[]): unknown[] { return m }
    getModelConfig(_model: string): ModelContextConfig {
      return { contextWindowSize: 100_000, maxOutputTokens: 4096, maxCompactOutputTokens: 20_000 }
    }
    supportsPromptCaching() { return false }
    supportsCacheEditing() { return false }
    async countTokens(_m: NormalizedMessage[], _t?: unknown[]): Promise<TokenCountResult | null> { return null }
    async generateCompactSummary(_m: NormalizedMessage[], _p: string, _o: GenerateSummaryOptions) { return '' }
    injectCacheBreakpoints(m: NormalizedMessage[], _s: CacheScope) { return m }
  }

  it('defaults to undefined (caller must fall back to claude strategy)', () => {
    const a = new StubAdapter()
    expect(a.compactPromptStrategy).toBeUndefined()
  })
})
```

If some of these imports already exist at the top of `tests/adapters.test.ts`, do not duplicate them — only add the missing ones.

- [ ] **Step 2: Run the test and verify it fails**

Run: `pnpm vitest run tests/adapters.test.ts -t 'compactPromptStrategy'`

Expected: FAIL — property `compactPromptStrategy` does not exist on `BaseLLMAdapter`.

- [ ] **Step 3: Add the getter to `BaseLLMAdapter`**

In `src/types/adapter.ts`, add a type-only import at the top (do not introduce a runtime import to avoid circular deps):

```typescript
import type { NormalizedMessage } from './message.js'
import type { ModelContextConfig } from './context.js'
import type { CacheScope } from './cache.js'
import type { CompactionQualityScore, CompactPromptStrategy } from './compaction.js'
```

Then inside the `BaseLLMAdapter` class body, after the existing `evaluateCompactionQuality?` optional method declaration, append:

```typescript
  // ── Optional: pluggable compact prompt strategy ───────────────────────

  /**
   * Adapter-recommended compact prompt strategy.
   *
   * Default: `undefined`. Callers resolving the prompt strategy fall back
   * through coordinator config → adapter default → hardcoded Claude strategy.
   *
   * Returning `undefined` here (instead of importing and returning
   * `claudeCompactPromptStrategy`) keeps `src/types/adapter.ts` free of any
   * dependency on `src/compaction/`, avoiding a module-layer inversion.
   *
   * Subclasses that want to ship an adapter-specific default (e.g.,
   * `OpenAIAdapter` returning `openaiCompactPromptStrategy`) should override
   * this getter.
   */
  get compactPromptStrategy(): CompactPromptStrategy | undefined {
    return undefined
  }
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm vitest run tests/adapters.test.ts -t 'compactPromptStrategy'`

Expected: PASS (1 test).

- [ ] **Step 5: Run full adapter tests to verify no regressions**

Run: `pnpm vitest run tests/adapters.test.ts`

Expected: ALL PASS (original + 1 new).

- [ ] **Step 6: Commit**

```bash
git add src/types/adapter.ts tests/adapters.test.ts
git commit -m "feat(adapter): add optional compactPromptStrategy getter on BaseLLMAdapter"
```

---

## Task 3: Implement `claudeCompactPromptStrategy` with byte-equality tests

**Files:**

- Create: `src/compaction/full/prompt-strategy.ts`
- Test: `tests/prompt-strategy.test.ts` (extend)

- [ ] **Step 1: Add byte-equality test cases to `tests/prompt-strategy.test.ts`**

Append to `tests/prompt-strategy.test.ts`:

```typescript
import {
  buildCompactPrompt,
  buildPartialCompactPrompt,
  buildIncrementalCompactPrompt,
} from '../src/compaction/full/prompt-builder.js'
import { claudeCompactPromptStrategy } from '../src/compaction/full/prompt-strategy.js'

describe('claudeCompactPromptStrategy byte-equality with legacy functions', () => {
  const cases: Array<{
    label: string
    customInstructions?: string
    dedupAnnotation?: string
  }> = [
    { label: 'empty' },
    { label: 'with customInstructions', customInstructions: 'focus on TypeScript changes' },
    { label: 'with dedupAnnotation', dedupAnnotation: '\n## Semantic Dedup Guidance\n- Message 5\n' },
    {
      label: 'with both',
      customInstructions: 'focus on tests',
      dedupAnnotation: '\n## Semantic Dedup Guidance\n- Message 3\n',
    },
  ]

  for (const c of cases) {
    it(`buildFull: ${c.label}`, () => {
      const merged = [c.customInstructions, c.dedupAnnotation].filter(Boolean).join('') || undefined
      expect(claudeCompactPromptStrategy.buildFull(c)).toBe(buildCompactPrompt(merged))
    })

    it(`buildPartial: ${c.label}`, () => {
      const merged = [c.customInstructions, c.dedupAnnotation].filter(Boolean).join('') || undefined
      expect(claudeCompactPromptStrategy.buildPartial(c)).toBe(buildPartialCompactPrompt(merged))
    })

    it(`buildIncremental: ${c.label}`, () => {
      const merged = [c.customInstructions, c.dedupAnnotation].filter(Boolean).join('') || undefined
      expect(
        claudeCompactPromptStrategy.buildIncremental({ ...c, previousSummary: 'PREV_SUMMARY' }),
      ).toBe(buildIncrementalCompactPrompt('PREV_SUMMARY', merged))
    })
  }

  it('name is "claude"', () => {
    expect(claudeCompactPromptStrategy.name).toBe('claude')
  })
})
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `pnpm vitest run tests/prompt-strategy.test.ts -t 'byte-equality'`

Expected: FAIL — module `../src/compaction/full/prompt-strategy.js` does not exist.

- [ ] **Step 3: Create `src/compaction/full/prompt-strategy.ts`**

Create the file with this exact content:

```typescript
/**
 * Claude compact prompt strategy — byte-equal wrapper over the legacy
 * functions in `./prompt-builder.ts`. This file is the default strategy
 * and the hardcoded fallback at the bottom of the resolution chain.
 *
 * See docs/superpowers/specs/2026-04-08-compact-prompt-strategy-design.md §3.2.
 */

import type {
  CompactPromptStrategy,
  CompactPromptOptions,
  IncrementalCompactPromptOptions,
} from '../../types/compaction.js'
import {
  buildCompactPrompt,
  buildPartialCompactPrompt,
  buildIncrementalCompactPrompt,
} from './prompt-builder.js'

/**
 * Joins optional `customInstructions` and `dedupAnnotation` into a single string
 * to pass to the legacy `buildCompactPrompt` family. Returns `undefined` if both
 * are empty, preserving the legacy behavior of "no Additional Instructions section".
 */
export function joinInstructions(
  customInstructions: string | undefined,
  dedupAnnotation: string | undefined,
): string | undefined {
  const parts = [customInstructions, dedupAnnotation].filter((p): p is string => !!p)
  if (parts.length === 0) return undefined
  return parts.join('')
}

export const claudeCompactPromptStrategy: CompactPromptStrategy = {
  name: 'claude',
  buildFull(opts: CompactPromptOptions): string {
    return buildCompactPrompt(joinInstructions(opts.customInstructions, opts.dedupAnnotation))
  },
  buildPartial(opts: CompactPromptOptions): string {
    return buildPartialCompactPrompt(joinInstructions(opts.customInstructions, opts.dedupAnnotation))
  },
  buildIncremental(opts: IncrementalCompactPromptOptions): string {
    return buildIncrementalCompactPrompt(
      opts.previousSummary,
      joinInstructions(opts.customInstructions, opts.dedupAnnotation),
    )
  },
}
```

- [ ] **Step 4: Run the byte-equality tests and verify they pass**

Run: `pnpm vitest run tests/prompt-strategy.test.ts`

Expected: ALL PASS (original 1 type smoke test + 13 byte-equality tests = 14 total).

- [ ] **Step 5: Run typecheck and full test suite**

Run: `pnpm typecheck && pnpm test`

Expected: PASS, no regressions.

- [ ] **Step 6: Commit**

```bash
git add src/compaction/full/prompt-strategy.ts tests/prompt-strategy.test.ts
git commit -m "feat(compaction): add claudeCompactPromptStrategy byte-equal wrapper"
```

---

## Task 4: Implement `openaiCompactPromptStrategy` with acceptance checklist tests

**Files:**

- Create: `src/compaction/full/prompt-strategy-openai.ts`
- Test: `tests/prompt-strategy.test.ts` (extend)

- [ ] **Step 1: Add acceptance checklist tests for the OpenAI strategy**

Append to `tests/prompt-strategy.test.ts`:

```typescript
import { openaiCompactPromptStrategy } from '../src/compaction/full/prompt-strategy-openai.js'

describe('openaiCompactPromptStrategy structural acceptance checklist', () => {
  const claudeTools = ['Read', 'Bash', 'Grep', 'Glob', 'Edit', 'Write']
  const claudeToolsRegex = new RegExp(`\\b(${claudeTools.join('|')})\\b`)

  const claudeBaselineLength = buildCompactPrompt('').length

  describe('buildFull', () => {
    const out = openaiCompactPromptStrategy.buildFull({})

    it('contains required Markdown headers', () => {
      expect(out).toContain('# Task')
      expect(out).toContain('# Analysis Process')
      expect(out).toContain('# Required Sections')
      expect(out).toContain('# Example Output')
    })

    it('contains <analysis> and <summary> output delimiters', () => {
      expect(out).toContain('<analysis>')
      expect(out).toContain('</analysis>')
      expect(out).toContain('<summary>')
      expect(out).toContain('</summary>')
    })

    it('contains all 9 section labels from the Claude template', () => {
      const labels = [
        'Primary Request and Intent',
        'Key Technical Concepts',
        'Files and Code Sections',
        'Errors and fixes',
        'Problem Solving',
        'All user messages',
        'Pending Tasks',
        'Current Work',
        'Optional Next Step',
      ]
      for (const label of labels) {
        expect(out).toContain(label)
      }
    })

    it('does NOT contain Claude Code tool names as whole words', () => {
      expect(out).not.toMatch(claudeToolsRegex)
    })

    it('does NOT contain the Claude NO_TOOLS_TRAILER text', () => {
      expect(out).not.toContain('REMINDER: Do NOT call any tools')
    })

    it('is strictly shorter than the Claude baseline prompt', () => {
      expect(out.length).toBeLessThan(claudeBaselineLength)
    })

    it('omits the Additional Instructions section when both opts are empty', () => {
      expect(out).not.toContain('# Additional Instructions')
    })

    it('includes the Additional Instructions section when customInstructions is set', () => {
      const withCustom = openaiCompactPromptStrategy.buildFull({ customInstructions: 'focus on tests' })
      expect(withCustom).toContain('# Additional Instructions')
      expect(withCustom).toContain('focus on tests')
    })

    it('includes dedupAnnotation when set', () => {
      const withDedup = openaiCompactPromptStrategy.buildFull({
        dedupAnnotation: '\n## Semantic Dedup Guidance\n- Message 3\n',
      })
      expect(withDedup).toContain('Semantic Dedup Guidance')
    })
  })

  describe('buildPartial', () => {
    it('uses the same header structure and still references <analysis>/<summary>', () => {
      const out = openaiCompactPromptStrategy.buildPartial({})
      expect(out).toContain('# Task')
      expect(out).toContain('# Required Sections')
      expect(out).toContain('<analysis>')
      expect(out).toContain('<summary>')
      expect(out).not.toMatch(claudeToolsRegex)
    })

    it('mentions the partial-only semantic (focuses on recent segment)', () => {
      const out = openaiCompactPromptStrategy.buildPartial({})
      // Partial prompts must indicate they only summarize the recent/tail portion,
      // not the whole conversation.
      expect(out.toLowerCase()).toMatch(/recent|this segment|portion/)
    })
  })

  describe('buildIncremental', () => {
    it('wraps previousSummary in a <previous-summary> block', () => {
      const out = openaiCompactPromptStrategy.buildIncremental({ previousSummary: 'PREV_SUMMARY_CONTENT' })
      expect(out).toContain('<previous-summary>')
      expect(out).toContain('PREV_SUMMARY_CONTENT')
      expect(out).toContain('</previous-summary>')
    })

    it('still uses markdown header scaffolding', () => {
      const out = openaiCompactPromptStrategy.buildIncremental({ previousSummary: 'X' })
      expect(out).toContain('# Task')
    })
  })

  it('name is "openai"', () => {
    expect(openaiCompactPromptStrategy.name).toBe('openai')
  })
})
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `pnpm vitest run tests/prompt-strategy.test.ts -t 'openaiCompactPromptStrategy'`

Expected: FAIL — module `../src/compaction/full/prompt-strategy-openai.js` does not exist.

- [ ] **Step 3: Create `src/compaction/full/prompt-strategy-openai.ts`**

Create the file with this exact content:

```typescript
/**
 * OpenAI compact prompt strategy — Markdown-scaffolded variant of the Claude
 * 9-section compact template, validated against the OpenAI prompt engineering
 * guide (https://developers.openai.com/api/docs/guides/prompt-engineering).
 *
 * Differences from claudeCompactPromptStrategy:
 *   1. Instruction scaffolding uses Markdown headers (`# Task`, `# Required Sections`, ...)
 *      instead of flat prose.
 *   2. Preamble is trimmed — no Claude Code tool names (Read/Bash/Grep/...).
 *   3. No NO_TOOLS_TRAILER — OpenAIAdapter.generateCompactSummary does not pass
 *      a `tools` field, which per OpenAI docs defaults tool_choice to 'none'.
 *
 * Kept identical to Claude strategy:
 *   - <analysis> / <summary> XML tags as output delimiters (OpenAI officially
 *     supports XML tags for content delimitation)
 *   - The 9-section output contract
 *   - The example output block
 *
 * See docs/superpowers/specs/2026-04-08-compact-prompt-strategy-design.md §3.2.
 */

import type {
  CompactPromptStrategy,
  CompactPromptOptions,
  IncrementalCompactPromptOptions,
} from '../../types/compaction.js'

const OPENAI_PREAMBLE = `Respond with plain text only. Your response must be an <analysis> block followed by a <summary> block — nothing else.

`

const REQUIRED_SECTIONS_BODY = `Your <summary> block must contain these nine sections in order:

1. Primary Request and Intent: Capture all of the user's explicit requests and intents in detail.
2. Key Technical Concepts: List all important technical concepts, technologies, and frameworks discussed.
3. Files and Code Sections: Enumerate specific files and code sections examined, modified, or created. Include full code snippets where applicable and a summary of why each file read or edit is important.
4. Errors and fixes: List all errors encountered and how they were fixed. Pay special attention to user feedback, especially corrections.
5. Problem Solving: Document problems solved and any ongoing troubleshooting.
6. All user messages: List ALL user messages that are not tool results. These are critical for understanding feedback and changing intent.
7. Pending Tasks: Outline any pending tasks explicitly requested.
8. Current Work: Describe precisely what was being worked on immediately before this summary request, with file names and code snippets where applicable.
9. Optional Next Step: List the next step related to the most recent work. If there is a next step, include direct quotes from the most recent conversation showing exactly what task you were working on and where you left off.`

const EXAMPLE_OUTPUT_BODY = `<analysis>
[Your chronological thought process, covering every required element thoroughly]
</analysis>

<summary>
1. Primary Request and Intent:
   [Detailed description]

2. Key Technical Concepts:
   - [Concept 1]
   - [Concept 2]

3. Files and Code Sections:
   - [File Name 1]
     - [Why this file is important]
     - [Changes made, if any]
     - [Important code snippet]

4. Errors and fixes:
   - [Error 1]: [How fixed] / [User feedback if any]

5. Problem Solving:
   [Description]

6. All user messages:
   - [Message 1]

7. Pending Tasks:
   - [Task 1]

8. Current Work:
   [Precise description]

9. Optional Next Step:
   [Next step with direct quote]
</summary>`

const FULL_ANALYSIS_BODY = `Before your final summary, wrap your thinking in <analysis> tags. Chronologically analyze each message and section of the conversation. For each section, identify:

- The user's explicit requests and intents
- Your approach to addressing them
- Key decisions, technical concepts, and code patterns
- Specific details: file names, full code snippets, function signatures, file edits
- Errors encountered and how they were fixed
- User feedback, especially corrections

Double-check for technical accuracy and completeness.`

const PARTIAL_ANALYSIS_BODY = `Before your final summary, wrap your thinking in <analysis> tags. Focus ONLY on the messages in this recent segment (not any preserved earlier context). Identify:

- The user's explicit requests and intents within this segment
- Your approach to addressing them
- Key decisions, technical concepts, and code patterns
- Specific details: file names, full code snippets, function signatures, file edits
- Errors encountered and how they were fixed
- User feedback within this segment

Double-check for technical accuracy and completeness.`

function buildAdditionalInstructions(opts: CompactPromptOptions): string {
  const parts: string[] = []
  if (opts.customInstructions?.trim()) parts.push(opts.customInstructions.trim())
  if (opts.dedupAnnotation?.trim()) parts.push(opts.dedupAnnotation.trim())
  if (parts.length === 0) return ''
  return `\n\n# Additional Instructions\n\n${parts.join('\n\n')}`
}

function buildFullPrompt(opts: CompactPromptOptions): string {
  return (
    OPENAI_PREAMBLE +
    `# Task\n\nCreate a detailed summary of the conversation so far, paying close attention to the user's explicit requests and your previous actions. The summary should be thorough in capturing technical details, code patterns, and architectural decisions that would be essential for continuing development work without losing context.\n\n` +
    `# Analysis Process\n\n${FULL_ANALYSIS_BODY}\n\n` +
    `# Required Sections\n\n${REQUIRED_SECTIONS_BODY}\n\n` +
    `# Example Output\n\n${EXAMPLE_OUTPUT_BODY}` +
    buildAdditionalInstructions(opts)
  )
}

function buildPartialPrompt(opts: CompactPromptOptions): string {
  return (
    OPENAI_PREAMBLE +
    `# Task\n\nCreate a detailed summary of the RECENT portion of the conversation — the messages that follow earlier retained context. The earlier messages are being kept intact and do NOT need to be summarized. Focus your summary on this recent segment only.\n\n` +
    `# Analysis Process\n\n${PARTIAL_ANALYSIS_BODY}\n\n` +
    `# Required Sections\n\n${REQUIRED_SECTIONS_BODY}\n\n` +
    `# Example Output\n\n${EXAMPLE_OUTPUT_BODY}` +
    buildAdditionalInstructions(opts)
  )
}

function buildIncrementalPrompt(opts: IncrementalCompactPromptOptions): string {
  return (
    OPENAI_PREAMBLE +
    `# Task\n\nYou are updating an existing conversation summary with new information. The messages above the previous summary represent NEW conversation that occurred AFTER the previous summary was created.\n\nMerge the new information into the existing summary. Preserve ALL critical details from the previous summary unless explicitly contradicted. Add new technical details, decisions, file changes, and user requests. Maintain the same nine-section structure.\n\n` +
    `<previous-summary>\n${opts.previousSummary}\n</previous-summary>\n\n` +
    `# Analysis Process\n\n${FULL_ANALYSIS_BODY}\n\n` +
    `# Required Sections\n\n${REQUIRED_SECTIONS_BODY}\n\n` +
    `# Example Output\n\n${EXAMPLE_OUTPUT_BODY}` +
    buildAdditionalInstructions(opts)
  )
}

export const openaiCompactPromptStrategy: CompactPromptStrategy = {
  name: 'openai',
  buildFull: buildFullPrompt,
  buildPartial: buildPartialPrompt,
  buildIncremental: buildIncrementalPrompt,
}
```

- [ ] **Step 4: Run the test and verify it passes**

Run: `pnpm vitest run tests/prompt-strategy.test.ts -t 'openaiCompactPromptStrategy'`

Expected: PASS. If any acceptance checklist test fails, fix the strategy template until it passes — do not relax the test assertions (they are the binding contract from spec §3.2).

**Special attention**: the "strictly shorter than Claude baseline" assertion may fail if the OpenAI template accidentally grew too verbose. If so, tighten the section bodies (shorten the Required Sections preamble, trim the example) until the inequality holds.

- [ ] **Step 5: Run typecheck and full test suite**

Run: `pnpm typecheck && pnpm test`

Expected: PASS, no regressions to existing tests.

- [ ] **Step 6: Commit**

```bash
git add src/compaction/full/prompt-strategy-openai.ts tests/prompt-strategy.test.ts
git commit -m "feat(compaction): add openaiCompactPromptStrategy with acceptance checklist"
```

---

## Task 5: Wire `promptStrategy` into `fullCompact` and `partialCompact`

**Files:**

- Modify: `src/compaction/full/compactor.ts`
- Test: `tests/compactor-prompt-resolution.test.ts` (new file)

- [ ] **Step 1: Create the resolution chain test file**

Create `tests/compactor-prompt-resolution.test.ts`:

```typescript
import { describe, it, expect, beforeEach } from 'vitest'
import type { NormalizedMessage } from '../src/types/message.js'
import type {
  CompactPromptStrategy,
  CompactPromptOptions,
  IncrementalCompactPromptOptions,
} from '../src/types/compaction.js'
import type { ModelContextConfig } from '../src/types/context.js'
import type { CacheScope } from '../src/types/cache.js'
import type { GenerateSummaryOptions, TokenCountResult } from '../src/types/adapter.js'
import { BaseLLMAdapter } from '../src/types/adapter.js'
import { fullCompact, partialCompact } from '../src/compaction/full/compactor.js'
import { claudeCompactPromptStrategy } from '../src/compaction/full/prompt-strategy.js'
import { openaiCompactPromptStrategy } from '../src/compaction/full/prompt-strategy-openai.js'

// ── Test fixtures ─────────────────────────────────────────────────────────────

let capturedPrompt: string | null = null

class StubAdapter extends BaseLLMAdapter {
  private _strategy: CompactPromptStrategy | undefined = undefined

  setStrategy(s: CompactPromptStrategy | undefined) { this._strategy = s }
  override get compactPromptStrategy() { return this._strategy }

  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(m: NormalizedMessage[]): unknown[] { return m }
  getModelConfig(_m: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 4096, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(_m: NormalizedMessage[], _t?: unknown[]): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(_m: NormalizedMessage[], prompt: string, _o: GenerateSummaryOptions) {
    capturedPrompt = prompt
    return '<analysis>stub</analysis><summary>stub summary</summary>'
  }
  injectCacheBreakpoints(m: NormalizedMessage[], _s: CacheScope) { return m }
}

const SENTINEL_STRATEGY: CompactPromptStrategy = {
  name: 'sentinel',
  buildFull: (_opts: CompactPromptOptions) => 'SENTINEL_FULL_PROMPT',
  buildPartial: (_opts: CompactPromptOptions) => 'SENTINEL_PARTIAL_PROMPT',
  buildIncremental: (_opts: IncrementalCompactPromptOptions) => 'SENTINEL_INCREMENTAL_PROMPT',
}

function makeMessages(): NormalizedMessage[] {
  return [
    { uuid: 'u1', role: 'user', content: 'hello', timestamp: new Date() },
    { uuid: 'u2', role: 'assistant', content: 'hi', timestamp: new Date() },
    { uuid: 'u3', role: 'user', content: 'more', timestamp: new Date() },
    { uuid: 'u4', role: 'assistant', content: 'reply', timestamp: new Date() },
  ]
}

beforeEach(() => { capturedPrompt = null })

// ── fullCompact tests ─────────────────────────────────────────────────────────

describe('fullCompact prompt strategy resolution', () => {
  it('level 1: per-call options.promptStrategy wins', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(openaiCompactPromptStrategy)  // would normally win over Claude default
    await fullCompact(makeMessages(), adapter, { promptStrategy: SENTINEL_STRATEGY })
    expect(capturedPrompt).toBe('SENTINEL_FULL_PROMPT')
  })

  it('level 3: adapter.compactPromptStrategy wins when options.promptStrategy is absent', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(openaiCompactPromptStrategy)
    await fullCompact(makeMessages(), adapter, {})
    expect(capturedPrompt).toContain('# Task')  // OpenAI signature
    expect(capturedPrompt).toContain('# Required Sections')
  })

  it('level 4: claude fallback when both options and adapter are absent', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(undefined)
    await fullCompact(makeMessages(), adapter, {})
    expect(capturedPrompt).toContain('CRITICAL: Respond with TEXT ONLY')  // Claude signature
    expect(capturedPrompt).toContain('REMINDER')
  })
})

// ── partialCompact tests ──────────────────────────────────────────────────────

describe('partialCompact prompt strategy resolution', () => {
  it('level 1: per-call options.promptStrategy wins', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(openaiCompactPromptStrategy)
    await partialCompact(makeMessages(), adapter, {
      direction: 'up_to',
      pivotIndex: 2,
      promptStrategy: SENTINEL_STRATEGY,
    })
    expect(capturedPrompt).toBe('SENTINEL_PARTIAL_PROMPT')
  })

  it('level 3: adapter.compactPromptStrategy', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(openaiCompactPromptStrategy)
    await partialCompact(makeMessages(), adapter, { direction: 'up_to', pivotIndex: 2 })
    expect(capturedPrompt).toContain('# Task')
  })

  it('level 4: claude fallback', async () => {
    const adapter = new StubAdapter()
    await partialCompact(makeMessages(), adapter, { direction: 'up_to', pivotIndex: 2 })
    expect(capturedPrompt).toContain('CRITICAL: Respond with TEXT ONLY')
  })
})
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `pnpm vitest run tests/compactor-prompt-resolution.test.ts`

Expected: FAIL — `fullCompact` does not yet accept `promptStrategy` in options; all 6 tests fail.

- [ ] **Step 3: Add `promptStrategy` to `FullCompactOptions` and wire resolution in `fullCompact`**

Open `src/compaction/full/compactor.ts`. At the top of the file, add to the existing type imports and add the claude fallback import:

```typescript
import type { NormalizedMessage } from '../../types/message.js'
import type {
  CompactionResult,
  PartialCompactOptions,
  CompactPromptStrategy,
} from '../../types/compaction.js'
import type { BaseLLMAdapter } from '../../types/adapter.js'
import type { MessageImportanceScore } from '../../semantic/dedup-scorer.js'
import { estimateMessagesTokens, estimateMessageTokens } from '../../token/estimator.js'
import {
  stripImages,
  createCompactBoundaryMessage,
  createUUID,
} from '../../utils/message-helpers.js'
import { groupMessagesByApiRound, flattenApiRounds } from '../../utils/grouping.js'
import { buildCompactPrompt, buildPartialCompactPrompt, buildDedupAnnotation } from './prompt-builder.js'
import { claudeCompactPromptStrategy } from './prompt-strategy.js'
import { formatCompactSummary, wrapSummaryAsContext } from './summary-formatter.js'
```

(Preserve the existing `buildCompactPrompt`, `buildPartialCompactPrompt`, `buildDedupAnnotation` imports — the low-level functions are still used by `claudeCompactPromptStrategy` internally and `buildDedupAnnotation` is still called to render the annotation string.)

Update the `FullCompactOptions` type (around line 24):

```typescript
export type FullCompactOptions = {
  trigger?: 'auto' | 'manual'
  customInstructions?: string
  messagesToKeepCount?: number
  model?: string
  dedupScores?: MessageImportanceScore[]
  /** Optional compact prompt strategy override (per-call). Wins over adapter default and Claude fallback. */
  promptStrategy?: CompactPromptStrategy
}
```

In the `fullCompact` function body, replace the existing prompt construction. Find:

```typescript
  let effectiveInstructions = options.customInstructions
  if (options.dedupScores && options.dedupScores.length > 0) {
    const annotation = buildDedupAnnotation(options.dedupScores, messages)
    if (annotation) {
      effectiveInstructions = (effectiveInstructions ?? '') + annotation
    }
  }
  const prompt = buildCompactPrompt(effectiveInstructions)
```

and replace with:

```typescript
  const dedupAnnotation =
    options.dedupScores && options.dedupScores.length > 0
      ? buildDedupAnnotation(options.dedupScores, messages) || undefined
      : undefined

  const strategy: CompactPromptStrategy =
    options.promptStrategy
    ?? adapter.compactPromptStrategy
    ?? claudeCompactPromptStrategy

  const prompt = strategy.buildFull({
    customInstructions: options.customInstructions,
    dedupAnnotation,
  })
```

In the `partialCompact` function body, find:

```typescript
  const prompt = buildPartialCompactPrompt(options.customInstructions)
```

and replace with:

```typescript
  const strategy: CompactPromptStrategy =
    options.promptStrategy
    ?? adapter.compactPromptStrategy
    ?? claudeCompactPromptStrategy

  const prompt = strategy.buildPartial({
    customInstructions: options.customInstructions,
  })
```

- [ ] **Step 4: Run the new resolution tests**

Run: `pnpm vitest run tests/compactor-prompt-resolution.test.ts`

Expected: PASS (6 tests for `fullCompact` + `partialCompact`).

- [ ] **Step 5: Run the existing compaction tests to verify byte-equality for Claude path**

Run: `pnpm vitest run tests/compaction-coordinator.test.ts tests/partial-compact.test.ts tests/ptl-retry.test.ts tests/prompt-builder.test.ts`

Expected: ALL PASS. If any of these fail, the byte-equality for the default Claude path has broken — investigate immediately.

- [ ] **Step 6: Run full test suite + typecheck**

Run: `pnpm typecheck && pnpm test`

Expected: ALL PASS.

- [ ] **Step 7: Commit**

```bash
git add src/compaction/full/compactor.ts tests/compactor-prompt-resolution.test.ts
git commit -m "feat(compaction): wire promptStrategy resolution into fullCompact and partialCompact"
```

---

## Task 6: Wire `promptStrategy` into `incrementalCompact`

**Files:**

- Modify: `src/compaction/full/incremental-compactor.ts`
- Test: `tests/compactor-prompt-resolution.test.ts` (extend)

**Context** (verified from current source): `incrementalCompact` does **not** compute a dedup annotation — its options do not include `dedupScores` and the current prompt construction is a single line: `buildIncrementalCompactPrompt(options.previousSummary, options.customInstructions)`. The strategy wiring therefore omits `dedupAnnotation` entirely.

- [ ] **Step 1: Append the incremental resolution tests to `tests/compactor-prompt-resolution.test.ts`**

Append to the end of the file:

```typescript
import { incrementalCompact } from '../src/compaction/full/incremental-compactor.js'

describe('incrementalCompact prompt strategy resolution', () => {
  it('level 1: per-call options.promptStrategy wins', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(openaiCompactPromptStrategy)
    await incrementalCompact(makeMessages(), adapter, {
      previousSummary: 'PREV',
      promptStrategy: SENTINEL_STRATEGY,
    })
    expect(capturedPrompt).toBe('SENTINEL_INCREMENTAL_PROMPT')
  })

  it('level 3: adapter.compactPromptStrategy', async () => {
    const adapter = new StubAdapter()
    adapter.setStrategy(openaiCompactPromptStrategy)
    await incrementalCompact(makeMessages(), adapter, { previousSummary: 'PREV' })
    expect(capturedPrompt).toContain('# Task')
    expect(capturedPrompt).toContain('<previous-summary>')
    expect(capturedPrompt).toContain('PREV')
  })

  it('level 4: claude fallback', async () => {
    const adapter = new StubAdapter()
    await incrementalCompact(makeMessages(), adapter, { previousSummary: 'PREV' })
    expect(capturedPrompt).toContain('CRITICAL: Respond with TEXT ONLY')
    expect(capturedPrompt).toContain('PREV')
  })
})
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `pnpm vitest run tests/compactor-prompt-resolution.test.ts -t 'incrementalCompact'`

Expected: FAIL — `incrementalCompact` does not yet accept `promptStrategy`.

- [ ] **Step 3: Add `promptStrategy` to `IncrementalCompactOptions` and wire resolution**

Open `src/compaction/full/incremental-compactor.ts`.

**3a. Update the type imports at the top.** Replace the existing imports block:

```typescript
import type { NormalizedMessage } from '../../types/message.js'
import type { CompactionResult } from '../../types/compaction.js'
import type { BaseLLMAdapter, GenerateSummaryOptions } from '../../types/adapter.js'
import { estimateMessagesTokens } from '../../token/estimator.js'
import { stripImages, createCompactBoundaryMessage, createUUID } from '../../utils/message-helpers.js'
import { buildIncrementalCompactPrompt } from './prompt-builder.js'
import { formatCompactSummary, wrapSummaryAsContext } from './summary-formatter.js'
```

with:

```typescript
import type { NormalizedMessage } from '../../types/message.js'
import type { CompactionResult, CompactPromptStrategy } from '../../types/compaction.js'
import type { BaseLLMAdapter, GenerateSummaryOptions } from '../../types/adapter.js'
import { estimateMessagesTokens } from '../../token/estimator.js'
import { stripImages, createCompactBoundaryMessage, createUUID } from '../../utils/message-helpers.js'
import { claudeCompactPromptStrategy } from './prompt-strategy.js'
import { formatCompactSummary, wrapSummaryAsContext } from './summary-formatter.js'
```

Note: `buildIncrementalCompactPrompt` is no longer imported here directly — it is now reached only through `claudeCompactPromptStrategy`'s `buildIncremental` wrapper.

**3b. Add `promptStrategy` to `IncrementalCompactOptions`.** Replace the existing type block:

```typescript
export type IncrementalCompactOptions = {
  previousSummary: string
  trigger?: 'auto' | 'manual'
  customInstructions?: string
  messagesToKeepCount?: number
  model?: string
}
```

with:

```typescript
export type IncrementalCompactOptions = {
  previousSummary: string
  trigger?: 'auto' | 'manual'
  customInstructions?: string
  messagesToKeepCount?: number
  model?: string
  /** Optional compact prompt strategy override (per-call). Wins over adapter default and Claude fallback. */
  promptStrategy?: CompactPromptStrategy
}
```

**3c. Replace the prompt construction line.** Find line 31:

```typescript
  const prompt = buildIncrementalCompactPrompt(options.previousSummary, options.customInstructions)
```

Replace with:

```typescript
  const strategy: CompactPromptStrategy =
    options.promptStrategy
    ?? adapter.compactPromptStrategy
    ?? claudeCompactPromptStrategy

  const prompt = strategy.buildIncremental({
    previousSummary: options.previousSummary,
    customInstructions: options.customInstructions,
  })
```

`dedupAnnotation` is intentionally not passed — `incrementalCompact` does not accept `dedupScores` in its options, so there is no dedup annotation to render in this path.

- [ ] **Step 4: Run the new incremental tests**

Run: `pnpm vitest run tests/compactor-prompt-resolution.test.ts -t 'incrementalCompact'`

Expected: PASS (3 tests).

- [ ] **Step 5: Run the full resolution test file + existing incremental tests**

Run: `pnpm vitest run tests/compactor-prompt-resolution.test.ts tests/incremental-compactor.test.ts`

Expected: ALL PASS. No regression in the Claude byte-equal path.

- [ ] **Step 6: Run full test suite + typecheck**

Run: `pnpm typecheck && pnpm test`

Expected: ALL PASS.

- [ ] **Step 7: Commit**

```bash
git add src/compaction/full/incremental-compactor.ts tests/compactor-prompt-resolution.test.ts
git commit -m "feat(compaction): wire promptStrategy resolution into incrementalCompact"
```

---

## Task 7: Wire `promptStrategy` into `CompactionCoordinator`

**Files:**

- Modify: `src/compaction/index.ts`
- Test: `tests/compaction-coordinator.test.ts` (extend)

- [ ] **Step 1: Add coordinator-level resolution tests to `tests/compaction-coordinator.test.ts`**

Open `tests/compaction-coordinator.test.ts`. The file already contains a `MockAdapter` class and a `makeConversation` helper. The new tests need a **capturing** variant of `MockAdapter` that records the prompt passed to `generateCompactSummary`. Add it near the existing `MockAdapter` class definition (around line 10-20), and then append the test block at the end of the file.

Add this class at the top of the file, right after the existing `MockAdapter` class (NOT inside any describe block):

```typescript
// Capturing variant of MockAdapter — records the prompt argument of
// generateCompactSummary. Used by promptStrategy resolution tests.
class CapturingMockAdapter extends BaseLLMAdapter {
  lastPrompt: string | null = null

  normalizeMessage(raw: unknown): NormalizedMessage { return raw as NormalizedMessage }
  denormalizeMessages(m: NormalizedMessage[]): unknown[] { return m }
  getModelConfig(_: string): ModelContextConfig {
    return { contextWindowSize: 200_000, maxOutputTokens: 32_000, maxCompactOutputTokens: 20_000 }
  }
  supportsPromptCaching() { return false }
  supportsCacheEditing() { return false }
  async countTokens(): Promise<TokenCountResult | null> { return null }
  async generateCompactSummary(
    _msgs: NormalizedMessage[],
    prompt: string,
    _opts: { maxOutputTokens: number; model?: string },
  ): Promise<string> {
    this.lastPrompt = prompt
    return '<summary>captured</summary>'
  }
  injectCacheBreakpoints(msgs: NormalizedMessage[], _: CacheScope): NormalizedMessage[] { return msgs }
}
```

(If `TokenCountResult` is not already imported in this file, add it to the existing `import type { TokenCountResult } from '../src/types/adapter.js'` line.)

Then append this describe block at the end of the file:

```typescript
import type { CompactPromptStrategy } from '../src/types/compaction.js'

describe('CompactionCoordinator.promptStrategy default forwarding', () => {
  const SENTINEL_STRATEGY: CompactPromptStrategy = {
    name: 'coord-sentinel',
    buildFull: () => 'COORD_FULL',
    buildPartial: () => 'COORD_PARTIAL',
    buildIncremental: () => 'COORD_INCREMENTAL',
  }

  const PER_CALL_STRATEGY: CompactPromptStrategy = {
    name: 'per-call',
    buildFull: () => 'PER_CALL_FULL',
    buildPartial: () => 'PER_CALL_PARTIAL',
    buildIncremental: () => 'PER_CALL_INCREMENTAL',
  }

  it('top-level config.promptStrategy is injected into fullCompact via tryCompact', async () => {
    const adapter = new CapturingMockAdapter()
    const coordinator = new CompactionCoordinator({
      microCompact: DEFAULT_MICROCOMPACT_CONFIG,
      promptStrategy: SENTINEL_STRATEGY,
    })
    // Skip micro to force fullCompact (4th positional arg `skipMicro = true`)
    const result = await coordinator.tryCompact(makeConversation(6), adapter, 'auto', true)
    expect(result.type).toBe('full')
    expect(adapter.lastPrompt).toBe('COORD_FULL')
  })

  it('tryPartialCompact uses coordinator default when options.promptStrategy is absent', async () => {
    const adapter = new CapturingMockAdapter()
    const coordinator = new CompactionCoordinator({
      microCompact: DEFAULT_MICROCOMPACT_CONFIG,
      promptStrategy: SENTINEL_STRATEGY,
    })
    await coordinator.tryPartialCompact(makeConversation(4), adapter, {
      direction: 'up_to',
      pivotIndex: 2,
      trigger: 'manual',
    })
    expect(adapter.lastPrompt).toBe('COORD_PARTIAL')
  })

  it('tryPartialCompact: per-call options.promptStrategy overrides coordinator default', async () => {
    const adapter = new CapturingMockAdapter()
    const coordinator = new CompactionCoordinator({
      microCompact: DEFAULT_MICROCOMPACT_CONFIG,
      promptStrategy: SENTINEL_STRATEGY,
    })
    await coordinator.tryPartialCompact(makeConversation(4), adapter, {
      direction: 'up_to',
      pivotIndex: 2,
      trigger: 'manual',
      promptStrategy: PER_CALL_STRATEGY,
    })
    expect(adapter.lastPrompt).toBe('PER_CALL_PARTIAL')
  })

  it('type-level lock: compaction.fullCompact.promptStrategy is a TS error (Finding 1)', () => {
    // This test has no runtime assertions — its value is the `@ts-expect-error`
    // directive below. If the Omit lock in CompactionCoordinatorConfig is
    // removed or weakened, the directive will become unused and TypeScript
    // will fail compilation with "Unused '@ts-expect-error' directive".
    //
    // Spec §5.2 "type-level lock test".

    // @ts-expect-error — promptStrategy must NOT be settable under fullCompact sub-config
    const bad: CompactionCoordinatorConfig = {
      microCompact: DEFAULT_MICROCOMPACT_CONFIG,
      fullCompact: { promptStrategy: SENTINEL_STRATEGY },
    }
    void bad  // silence unused-variable lint
    expect(true).toBe(true)
  })
})
```

(Make sure `CompactionCoordinatorConfig` is imported at the top of the test file: add `import type { CompactionCoordinatorConfig } from '../src/compaction/index.js'` alongside the existing `CompactionCoordinator` runtime import.)

- [ ] **Step 2: Run the tests and verify they fail**

Run: `pnpm vitest run tests/compaction-coordinator.test.ts -t 'promptStrategy default forwarding'`

Expected: FAIL — either `CompactionCoordinatorConfig` rejects `promptStrategy` at type-check time, or the captured prompt does not match the expected sentinel.

- [ ] **Step 3: Modify `src/compaction/index.ts`**

1. Add the type import near the existing imports:

   ```typescript
   import type {
     CompactionResult,
     MicroCompactionResult,
     MicrocompactConfig,
     PartialCompactOptions,
     CompactPromptStrategy,
   } from '../types/compaction.js'
   ```

2. Update `CompactionCoordinatorConfig` (around line 19) to add the top-level `promptStrategy` field AND tighten the `fullCompact` sub-config type:

   ```typescript
   export type CompactionCoordinatorConfig = {
     microCompact: MicrocompactConfig
     /** Session memory options; when set, session-memory compaction is preferred before full. */
     sessionMemory?: Omit<SessionMemoryCompactOptions, 'trigger'>
     /**
      * Per-full-compact options. Note: `promptStrategy` is intentionally omitted here
      * to enforce a single top-level slot for strategy configuration (see top-level
      * `promptStrategy` field below and spec §3.3 Finding 1).
      */
     fullCompact?: Omit<FullCompactOptions, 'trigger' | 'promptStrategy'>
     semanticDedup?: SemanticDedupConfig
     enableIncrementalCompact?: boolean
     /**
      * Coordinator-level default compact prompt strategy. Applies to all compaction
      * kinds (full, partial, incremental) unless a per-call override is supplied.
      *
      * Resolution precedence (highest to lowest):
      *   1. Per-call options.promptStrategy (e.g., caller of tryPartialCompact)
      *   2. This field (coordinator-level default)
      *   3. adapter.compactPromptStrategy
      *   4. claudeCompactPromptStrategy (hardcoded fallback)
      */
     promptStrategy?: CompactPromptStrategy
   }
   ```

3. Update the constructor to carry over the new field. Find:

   ```typescript
   constructor(config: Partial<CompactionCoordinatorConfig> = {}) {
     const base: CompactionCoordinatorConfig = {
       microCompact: config.microCompact ?? DEFAULT_MICROCOMPACT_CONFIG,
     }
     if (config.sessionMemory !== undefined) base.sessionMemory = config.sessionMemory
     if (config.fullCompact !== undefined) base.fullCompact = config.fullCompact
     if (config.semanticDedup !== undefined) base.semanticDedup = config.semanticDedup
     if (config.enableIncrementalCompact !== undefined) base.enableIncrementalCompact = config.enableIncrementalCompact
     this.config = base
   }
   ```

   Append the new field:

   ```typescript
   if (config.promptStrategy !== undefined) base.promptStrategy = config.promptStrategy
   ```

4. Merge the strategy into the `fullCompact` call inside `tryCompact()`. Find the lines around 131-137:

   ```typescript
   const fullCompactOptions: Omit<FullCompactOptions, 'trigger'> = { ...this.config.fullCompact }
   if (this.config.semanticDedup && typeof adapter.embedText === 'function') {
     const scorer = new SemanticDedupScorer(this.config.semanticDedup)
     const embedder = (text: string) => adapter.embedText!(text)
     fullCompactOptions.dedupScores = await scorer.scoreMessages(messages, embedder)
   }
   const fullResult = await fullCompact(messages, adapter, { ...fullCompactOptions, trigger })
   ```

   Replace the `fullResult` line with:

   ```typescript
   const fullResult = await fullCompact(messages, adapter, {
     ...fullCompactOptions,
     trigger,
     ...(this.config.promptStrategy !== undefined
       ? { promptStrategy: this.config.promptStrategy }
       : {}),
   })
   ```

   (The conditional spread is to satisfy `exactOptionalPropertyTypes: true` — we only write the field when we have a real value.)

   Also find the `incrementalCompact` call around line 117:

   ```typescript
   const result = await incrementalCompact(newMessagesSinceLast, adapter, {
     previousSummary: state.previousSummary,
     ...this.config.fullCompact,
     trigger,
   })
   ```

   Replace with:

   ```typescript
   const result = await incrementalCompact(newMessagesSinceLast, adapter, {
     previousSummary: state.previousSummary,
     ...this.config.fullCompact,
     trigger,
     ...(this.config.promptStrategy !== undefined
       ? { promptStrategy: this.config.promptStrategy }
       : {}),
   })
   ```

5. Update `tryPartialCompact` to merge with per-call precedence. Find:

   ```typescript
   async tryPartialCompact(
     messages: NormalizedMessage[],
     adapter: BaseLLMAdapter,
     options: PartialCompactOptions,
   ): Promise<CompactionCoordinatorResult> {
     const result = await partialCompact(messages, adapter, options)
     return { type: 'partial', result }
   }
   ```

   Replace with:

   ```typescript
   async tryPartialCompact(
     messages: NormalizedMessage[],
     adapter: BaseLLMAdapter,
     options: PartialCompactOptions,
   ): Promise<CompactionCoordinatorResult> {
     // Per-call override wins; fall back to coordinator-level default.
     // The low-level partialCompact() applies the remaining fallback levels
     // (adapter default, then hardcoded claude).
     const mergedStrategy = options.promptStrategy ?? this.config.promptStrategy
     const mergedOptions: PartialCompactOptions =
       mergedStrategy !== undefined
         ? { ...options, promptStrategy: mergedStrategy }
         : options
     const result = await partialCompact(messages, adapter, mergedOptions)
     return { type: 'partial', result }
   }
   ```

- [ ] **Step 4: Run the new coordinator tests**

Run: `pnpm vitest run tests/compaction-coordinator.test.ts -t 'promptStrategy default forwarding'`

Expected: PASS (4 tests: 3 resolution + 1 type-lock).

- [ ] **Step 5: Run the full coordinator test file**

Run: `pnpm vitest run tests/compaction-coordinator.test.ts`

Expected: ALL PASS (original + 4 new).

- [ ] **Step 6: Run full test suite + typecheck**

Run: `pnpm typecheck && pnpm test`

Expected: ALL PASS. No regressions anywhere.

- [ ] **Step 7: Commit**

```bash
git add src/compaction/index.ts tests/compaction-coordinator.test.ts
git commit -m "feat(coordinator): add top-level promptStrategy with per-call override merge"
```

---

## Task 8: Override `OpenAIAdapter.compactPromptStrategy` getter

**Files:**

- Modify: `src/adapters/openai.ts`
- Test: `tests/adapters.test.ts` (extend)

- [ ] **Step 1: Write the failing test**

Open `tests/adapters.test.ts`. Add this test (near the `compactPromptStrategy` test from Task 2):

```typescript
import { OpenAIAdapter } from '../src/adapters/openai.js'
import { AnthropicAdapter } from '../src/adapters/anthropic.js'
import { openaiCompactPromptStrategy } from '../src/compaction/full/prompt-strategy-openai.js'

describe('OpenAIAdapter.compactPromptStrategy', () => {
  it('returns openaiCompactPromptStrategy by default', () => {
    // Pass a minimal stub for the client field; the getter does not touch it.
    const adapter = new OpenAIAdapter({ client: {} as never, model: 'gpt-4o' })
    expect(adapter.compactPromptStrategy).toBe(openaiCompactPromptStrategy)
  })
})

describe('AnthropicAdapter.compactPromptStrategy', () => {
  it('returns undefined (inherits base default, falls back to claude at resolution time)', () => {
    const adapter = new AnthropicAdapter({ client: {} as never, model: 'claude-sonnet-4-6' })
    expect(adapter.compactPromptStrategy).toBeUndefined()
  })
})
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `pnpm vitest run tests/adapters.test.ts -t 'OpenAIAdapter.compactPromptStrategy'`

Expected: FAIL — `OpenAIAdapter.compactPromptStrategy` currently inherits `undefined`.

- [ ] **Step 3: Override the getter in `src/adapters/openai.ts`**

Open `src/adapters/openai.ts`. Add the import at the top (after the existing imports):

```typescript
import { openaiCompactPromptStrategy } from '../compaction/full/prompt-strategy-openai.js'
```

Inside the `OpenAIAdapter` class, add the override — a good spot is right after the existing `supportsCacheEditing()` method:

```typescript
  override get compactPromptStrategy() {
    return openaiCompactPromptStrategy
  }
```

- [ ] **Step 4: Run the tests and verify they pass**

Run: `pnpm vitest run tests/adapters.test.ts -t 'compactPromptStrategy'`

Expected: PASS (3 tests total: base default, OpenAI override, Anthropic inheritance).

- [ ] **Step 5: Run the full adapter test file + full suite**

Run: `pnpm vitest run tests/adapters.test.ts && pnpm typecheck && pnpm test`

Expected: ALL PASS.

- [ ] **Step 6: Commit**

```bash
git add src/adapters/openai.ts tests/adapters.test.ts
git commit -m "feat(openai-adapter): override compactPromptStrategy to return openai strategy"
```

---

## Task 9: Manual-partial end-to-end test via `ContextWindowManager`

**Files:**

- Test: `tests/context-manager.test.ts` (extend)
- Code: **NO CHANGE** — `ContextManagerConfig.compaction` already spreads into `CompactionCoordinator` at [src/middleware/context-manager.ts:138](../../../src/middleware/context-manager.ts#L138), so the new `promptStrategy` field flows through automatically. This task verifies that claim.

- [ ] **Step 1: Add a capturing adapter subclass and the e2e test**

Open `tests/context-manager.test.ts`. The file already contains a `MockAdapter` class whose `generateCompactSummary` returns a fixed string but does not capture the prompt argument. Add a capturing subclass near the existing `MockAdapter` (top of the file, before the first `describe`):

```typescript
// Capturing variant of MockAdapter — records the prompt argument of
// generateCompactSummary. Used by the manual-partial e2e test.
class CapturingMockAdapter extends MockAdapter {
  lastPrompt: string | null = null
  override async generateCompactSummary(
    _messages: NormalizedMessage[],
    prompt: string,
    _options: GenerateSummaryOptions,
  ): Promise<string> {
    this.lastPrompt = prompt
    return '<summary>captured e2e</summary>'
  }
}
```

Then append this describe block at the end of the file:

```typescript
import type { CompactPromptStrategy } from '../src/types/compaction.js'

describe('ContextWindowManager.partialCompact honors coordinator-level promptStrategy (Finding 2 e2e)', () => {
  it('manual partialCompact path feeds the prompt through the coordinator default strategy', async () => {
    const adapter = new CapturingMockAdapter(200_000)

    const sentinelStrategy: CompactPromptStrategy = {
      name: 'ctx-mgr-sentinel',
      buildFull: () => 'CTX_MGR_FULL',
      buildPartial: () => 'CTX_MGR_PARTIAL_SENTINEL',
      buildIncremental: () => 'CTX_MGR_INCREMENTAL',
    }

    const manager = new ContextWindowManager({
      adapter,
      model: 'claude-sonnet-4-6',
      autoCompact: false,
      microCompact: {
        timeBased: { enabled: false, gapThresholdMinutes: 60, keepRecent: 5 },
        cacheEdit: { enabled: false, triggerThreshold: 10, keepRecent: 5 },
      },
      compaction: {
        promptStrategy: sentinelStrategy,
      },
    })

    const messages: NormalizedMessage[] = [
      makeMsg('m1', 'user', 'hello'),
      makeMsg('m2', 'assistant', 'hi'),
      makeMsg('m3', 'user', 'next'),
      makeMsg('m4', 'assistant', 'ok'),
    ]

    await manager.partialCompact(messages, 'test-session', 'up_to', 2)

    expect(adapter.lastPrompt).toBe('CTX_MGR_PARTIAL_SENTINEL')
  })
})
```

(`makeMsg` is the existing helper already defined near the top of `tests/context-manager.test.ts`; `NormalizedMessage` and `GenerateSummaryOptions` are already imported at the top of the file.)

- [ ] **Step 2: Run the test**

Run: `pnpm vitest run tests/context-manager.test.ts -t 'Finding 2 e2e'`

Expected: PASS. **No production code change required.**

If the test fails, the forwarding assumption is wrong — STOP and investigate:
- Is `ContextManagerConfig.compaction` still typed as `Omit<CompactionCoordinatorConfig, 'microCompact'>`? (It should be.)
- Does the constructor still spread `...config.compaction` into `new CompactionCoordinator({...})`?
- If both are true but the test fails, there is a subtle shape mismatch — debug by logging `this.config.promptStrategy` inside the coordinator constructor.

- [ ] **Step 3: Run the full test suite**

Run: `pnpm typecheck && pnpm test`

Expected: ALL PASS.

- [ ] **Step 4: Commit**

```bash
git add tests/context-manager.test.ts
git commit -m "test(context-manager): e2e verify manual partialCompact honors coordinator promptStrategy"
```

---

## Task 10: Export new public APIs from `src/index.ts`

**Files:**

- Modify: `src/index.ts`
- Test: `tests/index.test.ts` (extend)

- [ ] **Step 1: Write the failing export test**

Open `tests/index.test.ts`. Find the existing export verification pattern and add:

```typescript
import {
  claudeCompactPromptStrategy,
  openaiCompactPromptStrategy,
} from '../src/index.js'
import type {
  CompactPromptStrategy,
  CompactPromptOptions,
  IncrementalCompactPromptOptions,
} from '../src/index.js'

describe('public API exports — compact prompt strategy', () => {
  it('exports claudeCompactPromptStrategy', () => {
    expect(claudeCompactPromptStrategy).toBeDefined()
    expect(claudeCompactPromptStrategy.name).toBe('claude')
  })

  it('exports openaiCompactPromptStrategy', () => {
    expect(openaiCompactPromptStrategy).toBeDefined()
    expect(openaiCompactPromptStrategy.name).toBe('openai')
  })

  it('type exports compile (type-only smoke test)', () => {
    const stub: CompactPromptStrategy = {
      name: 'test',
      buildFull: (_: CompactPromptOptions) => '',
      buildPartial: (_: CompactPromptOptions) => '',
      buildIncremental: (_: IncrementalCompactPromptOptions) => '',
    }
    expect(stub.name).toBe('test')
  })
})
```

- [ ] **Step 2: Run the test and verify it fails**

Run: `pnpm vitest run tests/index.test.ts -t 'compact prompt strategy'`

Expected: FAIL — `claudeCompactPromptStrategy`, `openaiCompactPromptStrategy`, and the type exports are not yet re-exported from `src/index.ts`.

- [ ] **Step 3: Add the exports**

Open `src/index.ts`. Find the compaction module exports section (around line 103-119, after the `CompactionCoordinator` export). Append:

```typescript
// ── Compact prompt strategies (pluggable) ──────────────────────────────────
export type {
  CompactPromptStrategy,
  CompactPromptOptions,
  IncrementalCompactPromptOptions,
} from './types/compaction.js'
export { claudeCompactPromptStrategy } from './compaction/full/prompt-strategy.js'
export { openaiCompactPromptStrategy } from './compaction/full/prompt-strategy-openai.js'
```

- [ ] **Step 4: Run the test and verify it passes**

Run: `pnpm vitest run tests/index.test.ts -t 'compact prompt strategy'`

Expected: PASS (3 tests).

- [ ] **Step 5: Run full test suite + typecheck + build**

Run: `pnpm typecheck && pnpm test && pnpm build`

Expected: ALL PASS. `pnpm build` should produce `dist/` with the new exports.

- [ ] **Step 6: Commit**

```bash
git add src/index.ts tests/index.test.ts
git commit -m "feat(api): export CompactPromptStrategy types and built-in strategies"
```

---

## Task 11: Update `README.md`

**Files:**

- Modify: `README.md`

- [ ] **Step 1: Add a feature bullet to the features list**

Open `README.md`. Find the "特性" (features) list around lines 9-19. Insert a new bullet after the "供应商无关" bullet (around line 16):

```markdown
- **可插拔 Compact Prompt 策略**：内置 `claudeCompactPromptStrategy` / `openaiCompactPromptStrategy` 两套，通过 `CompactPromptStrategy` 接口支持自定义；`OpenAIAdapter` 自动使用 OpenAI 优化版 prompt
```

- [ ] **Step 2: Extend the "自定义适配器" example**

Find the "自定义适配器" section (around lines 133-147). After the existing `MyAdapter` class example, append:

````markdown
适配器可通过 override `compactPromptStrategy` getter 声明自己的默认 prompt 策略：

```typescript
import {
  BaseLLMAdapter,
  openaiCompactPromptStrategy,
  type CompactPromptStrategy,
} from 'tokamak'

class MyAdapter extends BaseLLMAdapter {
  // ... 其它必需方法 ...

  override get compactPromptStrategy(): CompactPromptStrategy {
    return openaiCompactPromptStrategy  // 或你自己实现的策略
  }
}
```

也可以在 `ContextWindowManager` 构造时通过 `compaction.promptStrategy` 指定协调器级别的默认策略，优先级高于 adapter 默认、低于每次调用的 per-call override：

```typescript
const manager = new ContextWindowManager({
  adapter,
  model: 'claude-sonnet-4-6',
  autoCompact: true,
  compaction: {
    promptStrategy: openaiCompactPromptStrategy,  // 协调器级别默认
  },
})
```
````

- [ ] **Step 3: Commit**

```bash
git add README.md
git commit -m "docs(readme): document CompactPromptStrategy and adapter override"
```

---

## Task 12: Final verification

**Files:** None — verification only.

- [ ] **Step 1: Run typecheck**

Run: `pnpm typecheck`

Expected: PASS, no errors.

- [ ] **Step 2: Run the entire test suite**

Run: `pnpm test`

Expected: ALL TESTS PASS. There should be at least ~15 new tests on top of the existing ~40 test files.

If anything fails, STOP and investigate. Do not mark this task complete with failing tests.

- [ ] **Step 3: Run build**

Run: `pnpm build`

Expected: clean build, `dist/` produced without warnings or errors.

- [ ] **Step 4: Verify the new public exports appear in `dist/index.d.ts`**

Run: `pnpm exec grep -E '(CompactPromptStrategy|claudeCompactPromptStrategy|openaiCompactPromptStrategy)' dist/index.d.ts`

Expected: output shows each of the three symbols is exported from `dist/index.d.ts`.

- [ ] **Step 5: Verify git log shows the expected task progression**

Run: `git log --oneline main..HEAD`

Expected: a clean sequence of commits corresponding to Tasks 1-11, each with a descriptive `feat:` / `docs:` / `test:` message. There should be no merge commits, no amends, no "WIP" / "fix typo" commits.

- [ ] **Step 6: Summary status check**

Run: `git status && git diff --stat main..HEAD`

Expected: working tree clean; diffstat shows only the files listed in the "File Structure" section at the top of this plan.

---

## Appendix: Rollback procedure

If any downstream consumer reports a regression after this lands:

1. **Fastest rollback**: since all behavior changes for OpenAI users are opt-out via `compaction.promptStrategy: claudeCompactPromptStrategy`, publish a patch release updating docs to suggest the opt-out as a workaround. No code revert needed.

2. **Full revert**: if the changes break the Claude byte-equal path (would be a regression caught by Task 3 / 5 / 6 tests, so should be caught before merge), revert commits via:

   ```bash
   git revert HEAD~N..HEAD  # where N is the number of commits for this PR
   ```

3. **Partial revert**: if only the OpenAI strategy has an issue, users can override via `compaction.promptStrategy: claudeCompactPromptStrategy` or `OpenAIAdapter` can be patched to temporarily return `undefined` from `compactPromptStrategy` instead of `openaiCompactPromptStrategy`.
