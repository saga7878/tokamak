# Compact Prompt Strategy — Design

**Date**: 2026-04-08
**Status**: Approved, awaiting implementation plan
**Scope**: Make `src/compaction/full/prompt-builder.ts` support multiple LLM vendors via a pluggable strategy interface, and ship two built-in strategies (Claude and OpenAI).

---

## 1. Problem

Current state of `src/compaction/full/prompt-builder.ts`:

- Prompt content is deeply Claude-flavored: XML output delimiters, 9-section structure, and a `NO_TOOLS_PREAMBLE` that hardcodes Claude Code tool names (`Read, Bash, Grep, Glob, Edit, Write`).
- `fullCompact` / `partialCompact` / `incrementalCompact` call `buildCompactPrompt()` etc. directly — there is no injection point.
- `BaseLLMAdapter` only exposes `generateCompactSummary(messages, prompt, opts)`; the adapter owns the LLM call but does **not** own the prompt.

Consequence: `OpenAIAdapter` is effectively a half-finished product — it can call the OpenAI API, but it is fed a Claude-optimized prompt. Anyone using a third-party adapter is in the same position.

## 2. Goal

Introduce a `CompactPromptStrategy` interface that decouples "what prompt text to build" from "which LLM to call", and deliver two built-in strategies aligned with the current set of built-in adapters. External callers can provide their own strategy without forking the library.

Non-goals for this PR:

- No registry / factory / name-based lookup (YAGNI — strategies are passed as objects).
- No changes to `session-memory` or micro compaction (they do not call the LLM).
- No changes to `summary-formatter.ts` — both built-in strategies produce the same `<analysis>` + `<summary>` output contract.
- No fixes to unrelated OpenAI adapter bugs discovered along the way (documented in §8 as follow-ups).

## 3. Architecture

### 3.1 Interface

The `CompactPromptStrategy` interface and its option types are defined in **`src/types/compaction.ts`** (co-located with other compaction-related public types). Concrete strategy instances live under `src/compaction/full/`. This layering lets `src/types/adapter.ts` import the interface type without pulling in compaction implementation code (avoiding module-layer inversion — see §3.3 step 2).

The shapes:

```typescript
export interface CompactPromptStrategy {
  /** Strategy identifier for logging / telemetry; not used for routing. */
  readonly name: string

  buildFull(opts: CompactPromptOptions): string
  buildPartial(opts: CompactPromptOptions): string
  buildIncremental(opts: IncrementalCompactPromptOptions): string
}

export interface CompactPromptOptions {
  customInstructions?: string
  /** Pre-rendered dedup annotation string (from `buildDedupAnnotation`). */
  dedupAnnotation?: string
}

export interface IncrementalCompactPromptOptions extends CompactPromptOptions {
  previousSummary: string
}
```

Design decisions:

- **One interface with three methods** (full / partial / incremental) rather than three interfaces, because the three prompts share the same "style DNA" (XML vs markdown, tool-disabling approach, language). Splitting them would force each implementer to duplicate the same style decisions in three places.
- **`dedupAnnotation` is pre-rendered by the caller**, not produced by the strategy. `buildDedupAnnotation()` is pure data-to-text transformation with no style content worth customizing per strategy.
- **`name` is for telemetry only**. No registry, no name-based routing — strategies are passed as object instances.
- **No `locale` field**. If a Chinese-output strategy is needed in the future, it will be a separate named strategy instance, not a parameter — this avoids forcing every strategy to handle locales it does not support.
- **Type location rationale**: see the paragraph above §3.1 — types in `src/types/compaction.ts`, instances in `src/compaction/full/prompt-strategy.ts` (Claude) and `src/compaction/full/prompt-strategy-openai.ts` (OpenAI).

### 3.2 Built-in strategies

#### `claudeCompactPromptStrategy`

Thin wrapper around the existing three functions. Byte-for-byte equivalent output for any given input:

```typescript
export const claudeCompactPromptStrategy: CompactPromptStrategy = {
  name: 'claude',
  buildFull: ({ customInstructions, dedupAnnotation }) =>
    buildCompactPrompt(joinInstructions(customInstructions, dedupAnnotation)),
  buildPartial: ({ customInstructions, dedupAnnotation }) =>
    buildPartialCompactPrompt(joinInstructions(customInstructions, dedupAnnotation)),
  buildIncremental: ({ previousSummary, customInstructions, dedupAnnotation }) =>
    buildIncrementalCompactPrompt(
      previousSummary,
      joinInstructions(customInstructions, dedupAnnotation),
    ),
}
```

Where `joinInstructions(a, b)` returns `a`, `b`, or `a + b` depending on which are present. This mirrors the current behavior in `fullCompact` where the dedup annotation is appended to `customInstructions` before being passed to `buildCompactPrompt`.

**Existing Claude prompt constants (`NO_TOOLS_PREAMBLE`, `NO_TOOLS_TRAILER`, `BASE_COMPACT_TEMPLATE`, `PARTIAL_COMPACT_TEMPLATE`, `DETAILED_ANALYSIS_INSTRUCTION`, `PARTIAL_ANALYSIS_INSTRUCTION`) and existing exported functions (`buildCompactPrompt`, `buildPartialCompactPrompt`, `buildIncrementalCompactPrompt`, `buildDedupAnnotation`) are not modified.**

#### `openaiCompactPromptStrategy`

New file `src/compaction/full/prompt-strategy-openai.ts`. Differs from Claude strategy in three ways — validated against the [OpenAI official prompt engineering guide](https://developers.openai.com/api/docs/guides/prompt-engineering):

##### Difference 1: Instruction scaffolding uses Markdown headers

Claude's template is flat prose. OpenAI's version reorganizes the same content under Markdown headers:

```markdown
# Task
Create a detailed summary of the conversation so far...

# Analysis Process
Before your final summary, wrap your thinking in <analysis> tags...

# Required Sections
Your <summary> block must contain these 9 sections in order:
1. Primary Request and Intent: ...
2. Key Technical Concepts: ...
...
9. Optional Next Step: ...

# Example Output
<analysis>...</analysis>
<summary>...</summary>

# Additional Instructions
{customInstructions if any}
{dedupAnnotation if any}
```

The 9-section structure and example block content are copied from the Claude template — they are universal and not Claude-specific.

##### Difference 2: Preamble is trimmed

The Claude preamble [prompt-builder.ts:7-14](../../../src/compaction/full/prompt-builder.ts#L7-L14) hardcodes Claude Code tool names. OpenAI version:

```text
Respond with plain text only. Your response must be an <analysis> block
followed by a <summary> block — nothing else.
```

##### Difference 3: No trailer reminder

The Claude `NO_TOOLS_TRAILER` is a text-based reminder to not call tools. The OpenAI strategy omits this because `OpenAIAdapter.generateCompactSummary` does not pass a `tools` field to the API, which per OpenAI docs means `tool_choice` defaults to `'none'`. The tool-disabling is enforced at the API layer, not in the prompt.

**What is kept unchanged from Claude strategy:**

- `<analysis>` and `<summary>` as output delimiters. Per the OpenAI docs: *"XML tags can help delineate where one piece of content ... begins and ends."* These tags are content delimiters (not structural markup), and OpenAI officially supports this pattern.
- The 9-section output contract.
- Example output block showing expected shape.

**Acceptance checklist for `openaiCompactPromptStrategy` output** (the exact prose is finalized during implementation; these invariants are binding):

- [ ] Contains Markdown headers `# Task`, `# Analysis Process`, `# Required Sections`, `# Example Output`
- [ ] Contains a `# Additional Instructions` section that is present iff `customInstructions` or `dedupAnnotation` is non-empty
- [ ] Contains the literal strings `<analysis>` and `<summary>` (both opening and closing tags) in the example block and instructions
- [ ] Contains all nine numbered section labels from the Claude template (`Primary Request and Intent` through `Optional Next Step`), in order
- [ ] Does NOT contain the strings `Read`, `Bash`, `Grep`, `Glob`, `Edit`, `Write` as whole words (Claude Code tool names removed from preamble)
- [ ] Does NOT contain the Claude `NO_TOOLS_TRAILER` text (`REMINDER: Do NOT call any tools`)
- [ ] Total character count is strictly less than the current Claude `buildCompactPrompt('')` output (because preamble is trimmed and trailer removed while adding only headers)
- [ ] `buildPartial` output substitutes the partial-specific analysis instruction (analog of `PARTIAL_ANALYSIS_INSTRUCTION`) but otherwise follows the same header structure
- [ ] `buildIncremental` output contains a `<previous-summary>` block wrapping the `previousSummary` argument

These become explicit assertions in `tests/compaction/prompt-strategy.test.ts` (§5.1).

### 3.3 Injection and wiring

**Resolution chain** — fully ordered precedence, highest priority first:

```text
1. per-call options.promptStrategy            (passed to the low-level function directly)
2. coordinator.config.promptStrategy          (coordinator-level default; applies to all compact kinds)
3. adapter.compactPromptStrategy              (adapter-recommended default; may be undefined)
4. claudeCompactPromptStrategy                (hardcoded fallback, always present)
```

**Where each level is enforced:**

- Levels **1, 3, 4** are resolved inside the low-level functions (`fullCompact`, `partialCompact`, `incrementalCompact`) with the expression
  `options.promptStrategy ?? adapter.compactPromptStrategy ?? claudeCompactPromptStrategy`.
- Level **2** is enforced by `CompactionCoordinator`: at every call site where it invokes a low-level function, the coordinator merges `this.config.promptStrategy` into the `options` argument — **but only if the caller did not already supply one** (so level 1 wins over level 2 on the manual-partial path, which accepts caller-provided `PartialCompactOptions`).
- To prevent a dual-write ambiguity (the issue Finding 1 flagged), `CompactionCoordinatorConfig.fullCompact` sub-config is typed to **exclude** `promptStrategy` via `Omit<FullCompactOptions, 'trigger' | 'promptStrategy'>`. In normal typed object-literal usage, nested placement under `compaction.fullCompact.promptStrategy` becomes a TypeScript error, steering callers to the single top-level `compaction.promptStrategy` slot. This is a strong *convention enforcement for typical usage*, not an absolute runtime guarantee — code that casts through `any` or pre-declares a wider type can still reach the nested position, which is an accepted limitation of structural typing.

**Invariant**: there is exactly one observable source of truth per call. A caller reading the resulting prompt can always explain which of the four levels produced it.

**File-by-file changes:**

1. **`src/types/compaction.ts`** — add `CompactPromptStrategy`, `CompactPromptOptions`, `IncrementalCompactPromptOptions` interfaces. Add optional `promptStrategy?: CompactPromptStrategy` to `PartialCompactOptions`.

2. **`src/types/adapter.ts`** — add optional getter to `BaseLLMAdapter`:

   ```typescript
   import type { CompactPromptStrategy } from './compaction.js'

   export abstract class BaseLLMAdapter {
     // ...existing members...

     /** Adapter-recommended compact prompt strategy. Default: undefined (caller falls back to claudeCompactPromptStrategy). */
     get compactPromptStrategy(): CompactPromptStrategy | undefined {
       return undefined
     }
   }
   ```

   Returning `undefined` by default (rather than importing and returning `claudeCompactPromptStrategy`) keeps `types/adapter.ts` free of any dependency on `compaction/`, avoiding a module-layer inversion.

3. **`src/compaction/full/prompt-strategy.ts`** — new file. Exports `claudeCompactPromptStrategy` and the shared `joinInstructions` helper.

4. **`src/compaction/full/prompt-strategy-openai.ts`** — new file. Exports `openaiCompactPromptStrategy` and the OpenAI-specific template constants (kept in a dedicated file so `prompt-strategy.ts` does not bloat with multi-hundred-line template literals).

5. **`src/compaction/full/compactor.ts`** —

   - Add `promptStrategy?: CompactPromptStrategy` to `FullCompactOptions`.
   - In `fullCompact`, replace the direct `buildCompactPrompt(effectiveInstructions)` call with:

     ```typescript
     const strategy =
       options.promptStrategy
       ?? adapter.compactPromptStrategy
       ?? claudeCompactPromptStrategy

     const prompt = strategy.buildFull({
       customInstructions: options.customInstructions,
       dedupAnnotation: options.dedupScores
         ? buildDedupAnnotation(options.dedupScores, messages)
         : undefined,
     })
     ```

   - `partialCompact` gets the same treatment using `strategy.buildPartial(...)`.

6. **`src/compaction/full/incremental-compactor.ts`** —

   - Add `promptStrategy?: CompactPromptStrategy` to `IncrementalCompactOptions`.
   - Replace the direct `buildIncrementalCompactPrompt(...)` call with the same three-level fallback resolution as in `fullCompact`, then call `strategy.buildIncremental({ previousSummary, customInstructions, dedupAnnotation })`.

7. **`src/compaction/index.ts`** —

   - Add top-level `promptStrategy?: CompactPromptStrategy` to `CompactionCoordinatorConfig`.
   - Change the `fullCompact` sub-config type from `Omit<FullCompactOptions, 'trigger'>` to `Omit<FullCompactOptions, 'trigger' | 'promptStrategy'>`. Under normal typed object-literal usage this makes nested placement (`compaction.fullCompact.promptStrategy`) a TypeScript error, steering callers to the single top-level slot and eliminating the dual-path ambiguity (Finding 1). Structural typing means this is a strong convention for typical usage rather than an absolute runtime lock — callers who cast through `any` or pre-declare wider types can still reach the nested shape, which we accept as a limitation of TS's structural system.
   - In `tryCompact` (line ~137), when invoking `fullCompact(messages, adapter, { ...fullCompactOptions, trigger })`, merge in `promptStrategy: this.config.promptStrategy`. The low-level `fullCompact` still applies the 4-level fallback, so `undefined` here is safe.
   - Same merge at the `incrementalCompact` call site (line ~117).
   - In `tryPartialCompact` (line ~149-156), merge with **caller-override precedence**:

     ```typescript
     const mergedOptions: PartialCompactOptions = {
       ...options,
       promptStrategy: options.promptStrategy ?? this.config.promptStrategy,
     }
     return { type: 'partial', result: await partialCompact(messages, adapter, mergedOptions) }
     ```

     This is the fix for the manual-partial bypass (Finding 2): per-call `PartialCompactOptions.promptStrategy` wins, falling back to coordinator default, then to the low-level 4-level chain.

8. **`src/middleware/context-manager.ts`** —

   - `ContextManagerConfig.compaction` allows `promptStrategy` (forwarded to `CompactionCoordinator` at construction time, line ~58-67).
   - **`ContextWindowManager.partialCompact()` (line 448-469) is not given a new parameter.** It passes `{ direction, pivotIndex, trigger: 'manual' }` to `tryPartialCompact` as before; the coordinator-level merge (change 7) is what ensures the strategy default flows through. Verified by a dedicated test (§5.2).

9. **`src/adapters/openai.ts`** — minimal diff (~6 lines):

   ```typescript
   import { openaiCompactPromptStrategy } from '../compaction/full/prompt-strategy-openai.js'

   export class OpenAIAdapter extends BaseLLMAdapter {
     // ...existing members...

     override get compactPromptStrategy() {
       return openaiCompactPromptStrategy
     }
   }
   ```

   **`generateCompactSummary` is not modified.** It already omits the `tools` field from the `chat.completions.create` call, which per OpenAI docs means `tool_choice` defaults to `'none'` — tool calls are already disabled.

10. **`src/adapters/anthropic.ts`** — no changes. Inherits the default `compactPromptStrategy` returning `undefined`; the fallback chain selects `claudeCompactPromptStrategy`, preserving current behavior exactly.

11. **`src/index.ts`** — new exports:

    ```typescript
    export type {
      CompactPromptStrategy,
      CompactPromptOptions,
      IncrementalCompactPromptOptions,
    } from './types/compaction.js'

    export { claudeCompactPromptStrategy } from './compaction/full/prompt-strategy.js'
    export { openaiCompactPromptStrategy } from './compaction/full/prompt-strategy-openai.js'
    ```

### 3.4 Components not touched

Explicitly called out because the blast-radius analysis depends on these remaining unchanged:

- `src/compaction/full/prompt-builder.ts` — original file with Claude constants and the three legacy exported functions. **Not modified.** The new Claude strategy wraps these functions.
- `src/compaction/full/summary-formatter.ts` — both strategies produce the same `<analysis>` + `<summary>` output contract, so parsing is unchanged.
- `src/compaction/session-memory/` — does not call the LLM, no prompt strategy needed.
- `src/compaction/micro/` — does not call the LLM, no prompt strategy needed.
- `src/compaction/reactive-compact.ts` — falls through to `fullCompact`, automatically benefits from the new mechanism without its own changes.
- `src/cache/`, `src/token/`, `src/semantic/`, `src/memory/` — unrelated to prompt content.

## 4. Data flow example

User calling `ContextWindowManager.prepareMessages()` with OpenAI adapter and auto-compact triggered:

```text
ContextWindowManager
  └─ CompactionCoordinator
      └─ fullCompact(messages, openaiAdapter, { /* no promptStrategy */ })
          ├─ resolves strategy:
          │    options.promptStrategy        → undefined
          │    adapter.compactPromptStrategy → openaiCompactPromptStrategy  ← selected
          │    (fallback not reached)
          ├─ strategy.buildFull({ customInstructions, dedupAnnotation })
          │    → returns OpenAI-flavored prompt string
          └─ adapter.generateCompactSummary(messages, prompt, opts)
              └─ OpenAI Chat Completions API (no tools field → tool_choice=none default)
                  → returns text with <analysis>...</analysis><summary>...</summary>
          formatCompactSummary(rawText) unchanged — parses <summary> block
```

User supplying a custom strategy explicitly:

```typescript
new ContextWindowManager({
  adapter: myAdapter,
  compaction: { promptStrategy: myCustomStrategy },  // ← wins the resolution chain
})
```

## 5. Testing

### 5.1 Strategy output tests

New file `tests/compaction/prompt-strategy.test.ts`:

- **Claude strategy byte-equality tests** (critical): for each of `buildFull` / `buildPartial` / `buildIncremental`, assert that the strategy's output is byte-for-byte equal to the corresponding legacy function output for a representative set of inputs (empty, with customInstructions, with dedupAnnotation, with both). This is the technical guarantee of zero behavior drift for existing Claude users.

- **OpenAI strategy structural tests**:
  - `buildFull` output contains `# Task`, `# Required Sections`, `# Example Output` markdown headers
  - `buildFull` output still contains `<analysis>` and `<summary>` tags (output contract preserved)
  - `buildFull` output does NOT contain the strings `Read`, `Bash`, `Grep`, `Glob`, `Edit`, `Write` as whole words (Claude Code tool names removed)
  - `buildFull` merges `customInstructions` and `dedupAnnotation` into the final prompt
  - `buildPartial` and `buildIncremental` follow the same structural expectations

### 5.2 Resolution chain tests

**Low-level function tests** — extend `tests/compaction/compactor.test.ts` (or add alongside):

- `fullCompact` uses `options.promptStrategy` when provided, verified by a stub strategy whose `buildFull` returns a unique sentinel string captured in a stub adapter's `generateCompactSummary`.
- `fullCompact` falls back to `adapter.compactPromptStrategy` when `options.promptStrategy` is absent.
- `fullCompact` falls back to `claudeCompactPromptStrategy` when both are absent (verified by a Claude-signature assertion on the captured prompt, e.g., `toContain('CRITICAL: Respond with TEXT ONLY')`).
- Same three tests for `partialCompact` and `incrementalCompact`. These three functions share the same resolution logic and can be covered via `describe.each`.

**Coordinator-level tests** — extend `tests/compaction-coordinator.test.ts`:

- `CompactionCoordinator` with top-level `promptStrategy` in config injects that strategy into the `fullCompact` call during `tryCompact()`. Verified via stub adapter that captures the prompt text.
- Same verification for the `incrementalCompact` call path (when `enableIncrementalCompact` + `previousSummary` trigger the incremental branch).
- `tryPartialCompact` with no per-call strategy uses the coordinator-level default.
- `tryPartialCompact` with a per-call `options.promptStrategy` overrides the coordinator-level default (per-call precedence wins).
- TypeScript compile-time check: attempting to set `compaction.fullCompact.promptStrategy` is a type error (the `Omit` lock from change 7). This is verified via an `// @ts-expect-error` comment in a dedicated type-test file (`tests/types/coordinator-config.type-test.ts` or inline in the coordinator test with a no-op runtime body).

**Manual-partial end-to-end test** — new test in `tests/context-manager.test.ts` (or wherever `ContextWindowManager` tests live):

- Construct `ContextWindowManager` with `compaction: { promptStrategy: stubStrategy }` where `stubStrategy.buildPartial` returns a sentinel.
- Call `manager.partialCompact(messages, sessionKey, 'up_to', pivotIndex)`.
- Assert the captured prompt in the stub adapter's `generateCompactSummary` equals the sentinel.
- This is the **acceptance test for Finding 2**: proves the manual partial path does not bypass the coordinator default.

### 5.3 Adapter getter tests

- `tests/adapters/openai.test.ts`: `new OpenAIAdapter(...).compactPromptStrategy === openaiCompactPromptStrategy`.
- `tests/adapters/anthropic.test.ts`: `new AnthropicAdapter(...).compactPromptStrategy` is `undefined`.

### 5.4 Regression guarantee

All 40+ existing vitest suites must pass without modification. If any existing test fails, the back-compat analysis has a gap and the design must be revisited before implementation continues.

## 6. Back-compat and behavior-change matrix

**Framing**: the change is **API-level additive** — every public type, export, and function either stays the same or gains an optional field / getter / export. No removals, no renames, no required new parameters. **However**, it is **not behaviorally inert**: `OpenAIAdapter` users get a different compact prompt after upgrading (see row below), and that prompt sits on top of two known `OpenAIAdapter` issues documented in §8 that can still cause compact to fail. "Fully additive" is reserved for the API surface description only.

| Public API | Change | Risk |
| --- | --- | --- |
| `buildCompactPrompt(customInstructions?)` | unchanged | zero |
| `buildPartialCompactPrompt(customInstructions?)` | unchanged | zero |
| `buildIncrementalCompactPrompt(prev, customInstructions?)` | unchanged | zero |
| `buildDedupAnnotation(scores, messages)` | unchanged | zero |
| `FullCompactOptions` | add optional `promptStrategy?` | zero (additive) |
| `PartialCompactOptions` | add optional `promptStrategy?` | zero (additive) |
| `IncrementalCompactOptions` | add optional `promptStrategy?` | zero (additive) |
| `BaseLLMAdapter` | add optional getter returning `undefined` by default | zero |
| `AnthropicAdapter` | unchanged | zero |
| `OpenAIAdapter` | override `compactPromptStrategy` getter | low (see below) |
| `ContextManagerConfig.compaction` | add optional `promptStrategy?` | zero (additive) |
| `summary-formatter.ts` | unchanged | zero |

**One behavior change**: users of `OpenAIAdapter` automatically get the OpenAI-flavored prompt after upgrading instead of the Claude-flavored one. The summary *text quality / wording* will differ. The summary *parsing* does not — both strategies output the same `<analysis>` + `<summary>` format, and `formatCompactSummary()` is unchanged.

Users who want the old behavior can pass `promptStrategy: claudeCompactPromptStrategy` explicitly. This will be documented as a behavior note in release notes, not a breaking change.

## 7. Migration paths

- **Users with Claude adapter**: zero-action upgrade. Claude strategy output is byte-equal to the legacy functions (§5.1 byte-equality tests enforce this).

- **Users with OpenAI adapter**: no API or config migration work required — existing code compiles and type-checks unchanged. At runtime, after upgrading, their `OpenAIAdapter` will feed GPT a new OpenAI-tuned prompt instead of the Claude-tuned one; the expected effect is better-structured summaries on GPT-family models, with *observable differences in summary wording*. **Runtime compact failures may still occur for the known cohorts documented in §8**, specifically: (i) `max_tokens` vs `max_completion_tokens` parameter name mismatch still blocks compact on `o1` / `o3` / GPT-5 series; (ii) `tool_result` denormalization still produces invalid payloads when compacting histories containing tool results. Users hitting either of these will see compact failures regardless of prompt strategy, and the failures are pre-existing bugs — this PR neither fixes nor worsens them. Users who want the exact old prompt text can opt out at any time via `compaction: { promptStrategy: claudeCompactPromptStrategy }`.

- **Users with a custom adapter** (extending `BaseLLMAdapter` directly): zero-action upgrade. Their adapter inherits the default `undefined` getter, so the fallback chain selects `claudeCompactPromptStrategy` — identical to pre-upgrade behavior. They can opt in to a custom strategy by overriding the getter in their adapter subclass, or by passing a coordinator-level default via `compaction.promptStrategy`.

## 8. Out-of-scope issues discovered during exploration

While reading `src/adapters/openai.ts` for §3.3 change 9, three unrelated issues surfaced. **None are fixed in this PR.** Documented here so they can be addressed in follow-up work:

1. **Prompt injection position** — `OpenAIAdapter.generateCompactSummary` appends the compact prompt as the trailing `user` turn ([openai.ts:91](../../../src/adapters/openai.ts#L91)). OpenAI's official guidance prefers one-shot instructions in the `system` / `developer` head message. Both work; the current form is inherited from the Claude convention.

2. **`max_tokens` parameter name** — [openai.ts:88](../../../src/adapters/openai.ts#L88) passes `max_tokens`, but `o1` / `o3` / GPT-5 series require `max_completion_tokens`. Will cause API rejection when compacting through these models. Real bug, independent of prompt strategy work.

3. **`tool_result` denormalization** — [openai.ts:148-151](../../../src/adapters/openai.ts#L148-L151) renders `tool_result` blocks as `{ role: 'tool', tool_call_id, content }` inside a content array, but the OpenAI API expects `tool` role messages to be top-level messages, not nested inside another message's content. Will produce structurally invalid payloads when compacting messages that contain tool results. Real bug, independent of prompt strategy work.

## 9. Semver and release notes

- Current version: 0.1.x (initial release at commit `f71292f`).
- **API surface** is additive only — new exports, new optional fields, new optional getter returning `undefined` by default.
- **Runtime behavior** for `OpenAIAdapter` users changes observably (new default prompt). See §6 framing and §7 OpenAI migration paragraph.
- Appropriate bump: **minor** (0.1.x → 0.2.0). No major bump required — no public symbol is removed or reshaped, and pre-upgrade behavior remains reachable via an explicit opt-out (`compaction.promptStrategy: claudeCompactPromptStrategy`).
- **Release notes must call out, in this order**:
  1. The new `CompactPromptStrategy` API and the two built-in strategies
  2. **Prominent warning for OpenAI users**: the `OpenAIAdapter` default-prompt change is combined with a clear disclaimer that this PR does **not** fix the pre-existing OpenAI compact issues tracked in §8 — specifically the `max_tokens`/`max_completion_tokens` mismatch affecting `o1`/`o3`/GPT-5 and the `tool_result` denormalization affecting histories with tool results. Users in either cohort should expect runtime compact failures regardless of prompt strategy and should watch for the follow-up PRs.
  3. The opt-out snippet for users who want to keep the old Claude-flavored prompt text

## 10. Work breakdown

- New code: ~400 lines (interface, Claude strategy wrapper, OpenAI strategy with template constants)
- New tests: ~200 lines across `prompt-strategy.test.ts`, extensions to `compactor.test.ts`, adapter tests
- Modified code: ~30 lines across `compactor.ts`, `incremental-compactor.ts`, `compaction/index.ts`, `types/adapter.ts`, `types/compaction.ts`, `middleware/context-manager.ts`, `adapters/openai.ts`, `src/index.ts`
- Modified docs: ~15 lines in `README.md` (features list + custom adapter example)

## 11. Open questions

None at approval time. All four design sections were reviewed and approved interactively before this document was written.
