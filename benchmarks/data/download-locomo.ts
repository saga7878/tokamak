/**
 * Download the LOCOMO benchmark dataset (locomo10.json) to this directory.
 *
 * Source: https://github.com/snap-research/locomo (raw file on the `main` branch).
 *   NOTE: The HuggingFace mirror for this dataset is currently empty — the canonical
 *   source is the snap-research GitHub repo.
 *
 * License: CC-BY-NC-4.0. This file is research-only and NON-COMMERCIAL.
 *   DO NOT COMMIT the downloaded `locomo10.json` — it must stay gitignored.
 *
 * Size / shape: ~2.8 MB, a JSON array of 10 conversations ("samples"),
 *   containing a total of 1986 questions across all `sample.qa` arrays.
 *
 * Usage:
 *   pnpm exec tsx benchmarks/data/download-locomo.ts
 *
 * Requires Node 22+ (uses the global `fetch`).
 */

import { writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const OUTPUT_PATH = resolve(
  dirname(new URL(import.meta.url).pathname),
  'locomo10.json',
);
const SOURCE_URL =
  'https://raw.githubusercontent.com/snap-research/locomo/main/data/locomo10.json';

interface LocomoSample {
  qa: unknown[];
}

async function main(): Promise<void> {
  if (existsSync(OUTPUT_PATH)) {
    console.log(`already downloaded: ${OUTPUT_PATH}`);
    return;
  }

  console.log(`fetching ${SOURCE_URL} ...`);
  const response = await fetch(SOURCE_URL);
  if (!response.ok) {
    throw new Error(
      `fetch failed: HTTP ${response.status} ${response.statusText}`,
    );
  }

  const text = await response.text();
  const byteLength = Buffer.byteLength(text, 'utf8');

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(
      `response body is not valid JSON: ${(err as Error).message}`,
    );
  }

  if (!Array.isArray(parsed)) {
    throw new Error(
      `expected top-level JSON array, got ${typeof parsed}`,
    );
  }
  if (parsed.length !== 10) {
    throw new Error(
      `expected exactly 10 conversations, got ${parsed.length}`,
    );
  }

  let totalQuestions = 0;
  for (let i = 0; i < parsed.length; i++) {
    const sample = parsed[i] as LocomoSample | undefined;
    if (!sample || !Array.isArray(sample.qa)) {
      throw new Error(`sample ${i} is missing a qa[] array`);
    }
    totalQuestions += sample.qa.length;
  }

  mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
  writeFileSync(OUTPUT_PATH, text, 'utf8');

  console.log(`wrote ${OUTPUT_PATH}`);
  console.log(`  bytes:         ${byteLength}`);
  console.log(`  conversations: ${parsed.length}`);
  console.log(`  questions:     ${totalQuestions}`);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`download-locomo: ${message}\n`);
  process.exit(1);
});
