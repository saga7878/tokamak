import type { BenchmarkReport } from './types.js'

/** 用于粗略成本估算的单价（USD/1M tokens） */
export interface TokenPricing {
  inputPerMTok: number
  outputPerMTok: number
}

/** Claude Sonnet 4.6 公开定价占位值，真实跑分前请按当下价格覆写 */
export const DEFAULT_PRICING: TokenPricing = {
  inputPerMTok: 3.0,
  outputPerMTok: 15.0,
}

export function estimateCost(report: BenchmarkReport, pricing = DEFAULT_PRICING): number {
  return (report.aggregate.totalTokensAfter / 1_000_000) * pricing.inputPerMTok
}

/** 把一组 report 渲染成等宽 markdown 表 */
export function formatReport(reports: BenchmarkReport[]): string {
  const header = [
    'strategy',
    'task',
    'avg_ratio',
    'avg_score',
    'retention',
    'tokens_after',
    'est_cost_$',
    'avg_latency_ms',
  ]
  const rows = reports.map((r) => [
    r.strategy,
    r.task,
    r.aggregate.avgCompressionRatio.toFixed(3),
    r.aggregate.avgScore.toFixed(3),
    r.aggregate.scoreRetention.toFixed(3),
    r.aggregate.totalTokensAfter.toString(),
    estimateCost(r).toFixed(4),
    r.aggregate.avgLatencyMs.toFixed(1),
  ])
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((row) => (row[i] ?? '').length)),
  )
  const pad = (s: string, i: number) => s.padEnd(widths[i] ?? 0)
  const fmtRow = (r: string[]) => '| ' + r.map((cell, i) => pad(cell, i)).join(' | ') + ' |'
  const sep = '|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|'
  return [fmtRow(header), sep, ...rows.map(fmtRow)].join('\n')
}
