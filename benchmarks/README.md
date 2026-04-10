# Tokamak Benchmarks

跑分目标：证明 Tokamak 在**相同任务质量下用更少 token**（或**相同 token 预算下保留更多任务质量**）优于朴素基线和其他开源方案。

## 设计原则

1. **可复现、可离线跑**：默认 harness 完全不需要 API key，使用合成数据 + Oracle judge，先确保框架本身正确，再接真实 LLM。
2. **基线优先**：先把 `NoopStrategy`、`TruncateStrategy`、`SlidingWindowStrategy` 跑稳，再接 `TokamakStrategy`，保证对比公平。
3. **指标帕累托**：最终报告画 `token_cost × task_score` 帕累托前沿，而不是单一分数排序。

## 目录结构

```text
benchmarks/
├── README.md              本文件
├── run.ts                 CLI 入口：pnpm bench
├── harness/
│   ├── types.ts           BenchmarkSample / ContextStrategy / TaskJudge / 报告类型
│   ├── runner.ts          runBenchmark(strategy, task, samples, judge)
│   ├── metrics.ts         成本估算 + 报告格式化
│   └── stub-judge.ts      OracleJudge（零 API key 的确定性打分）
├── strategies/
│   ├── shared.ts          共享 token 估算器（char/4），保证各策略指标同比
│   ├── noop.ts            基线 0：原样透传
│   ├── truncate.ts        基线 1：head+tail 截断
│   └── tokamak.ts         被测：包一层 ContextWindowManager
└── tasks/
    └── needle.ts          合成 Needle-in-a-Haystack 样本生成器
```

## 运行

```bash
pnpm bench
```

首次跑的是完全合成的 NIAH 任务，应在秒级内完成并打印一张对比表。

## 路线图

- [ ] Phase 1 — 本骨架：跑通 harness + Noop/Truncate 基线
- [ ] Phase 2 — 接 `TokamakStrategy`，用 MockAdapter 做确定性对比
- [ ] Phase 3 — 接入真实数据集：RULER 子集、LongBench-v2、∞Bench
- [ ] Phase 4 — 接入真实 LLM judge（Anthropic / OpenAI），报告加入真实 $ 成本
- [ ] Phase 5 — 对比竞品：LangChain ConversationSummaryMemory、LlamaIndex ChatMemoryBuffer、MemGPT/Letta、Mem0
- [ ] Phase 6 — SWE-Bench Lite：把 repo context 交给 Tokamak 压缩，跑 agent pass@1
- [ ] Phase 7 — 报告输出 JSON + markdown 帕累托图，挂到 README
