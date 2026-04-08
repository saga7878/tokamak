# CLAUDE.md

本文件用于指导 Claude Code（claude.ai/code）在此仓库工作。

## 项目概览

**Tokamak**（包名 `tokamak`）是一个 LLM 上下文窗口管理中间件库。核心定位："像磁场约束等离子体一样约束和压缩 LLM 上下文"——把**语义感知的递归压缩**与**三层 Prompt Cache 分区**组合进一个可插拔中间件，适配任意 LLM。

- 纯 TypeScript ESM 库，零运行时依赖
- Anthropic SDK / OpenAI SDK 为**可选** peer dependency，也可通过 `BaseLLMAdapter` 自定义适配
- 测试驱动，`tests/` 下有 40+ 份 vitest 套件覆盖各子模块

## 常用命令

```bash
pnpm install          # 安装依赖（packageManager: pnpm@10）
pnpm build            # tsc → dist/
pnpm typecheck        # tsc --noEmit
pnpm test             # vitest run（一次性跑全部）
pnpm test:watch       # vitest 监视模式
pnpm vitest run tests/<file>.test.ts   # 跑单个测试文件
```

TypeScript 严格模式开启（`strict` + `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess`）——修改类型时注意这些约束。

## 架构总览

入口文件 [src/index.ts](src/index.ts) 是整个公共 API 的聚合导出，是理解模块边界的最佳起点。主要分层：

```text
middleware/    ← 主中间件 ContextWindowManager，调用方每轮 API 调用前后触达的唯一入口
  ├─ context-manager.ts       主类：prepareMessages() / afterApiCall()
  ├─ threshold-calculator.ts  token 阈值 & 预警状态
  └─ compaction-session.ts    session 级压缩状态隔离

compaction/    ← 三级压缩策略协调器（完全复现 Claude Code autoCompactIfNeeded 逻辑）
  ├─ index.ts                 CompactionCoordinator——编排 micro → session-memory → full
  ├─ micro/                   时间微压缩 + cache-edit 微压缩（不调 LLM）
  ├─ session-memory/          会话记忆压缩（借用已有记忆，不额外调 LLM）
  ├─ full/                    全量压缩（调 LLM 生成摘要）+ 增量压缩变体
  ├─ reactive-compact.ts      遇到 prompt_too_long 错误时的反应式回退
  ├─ post-compact-attachments.ts   压缩后文件/技能重注入
  ├─ post-compact-cleanup.ts  压缩后清理回调链
  ├─ compact-hooks.ts         Pre/Post compact hooks
  ├─ tool-dedup.ts            工具调用去重
  ├─ importance-scorer.ts     消息重要性评分
  ├─ quality-evaluator.ts     压缩质量评估
  └─ async-scheduler.ts       异步压缩调度器

cache/         ← 三层 Prompt Cache（global / org / session）分区
  ├─ partition-manager.ts     CachePartitionManager——断点注入
  ├─ breakpoint-detector.ts   命中率下降检测（Phase 1/2）
  └─ stability-analyzer.ts    稳定性分析，决定断点位置

token/         ← 多种粒度的 token 计数/估算
  ├─ counter.ts               通过 adapter 走真实 SDK
  ├─ estimator.ts             纯本地估算（无需网络）
  └─ adaptive-budget.ts       自适应预算（B3）

adapters/      ← LLM 适配器
  ├─ anthropic.ts             AnthropicAdapter
  └─ openai.ts                OpenAIAdapter
                              （自定义适配器继承 types/adapter.ts 中的 BaseLLMAdapter）

semantic/      ← 可选语义能力（需注入 embedder）
  ├─ dedup-scorer.ts
  └─ similarity.ts

memory/        ← 可选跨会话长期记忆
  ├─ memory-store.ts          InMemoryStore / FileStore
  ├─ memory-extractor.ts
  └─ memory-retriever.ts

session-memory/← 会话内记忆抽取（喂给 compaction/session-memory/）

context/       ← 对话树（分支切换）
  └─ conversation-tree.ts

telemetry/     ← 遥测事件发射器（默认 noop，可接入自定义 emitter）
utils/         ← grouping / message-helpers / hash / context-analyzer
types/         ← 所有公共类型定义
```

### 数据流关键点

1. **调用方每轮 API 调用前**：`manager.prepareMessages(history, { sessionKey })` → 返回压缩/加了 cache 断点的 messages
2. **调用方每轮 API 调用后**：`manager.afterApiCall(sessionKey, usageSnapshot)` → 更新 token 预算、检测 cache break
3. 压缩优先级严格遵循 Claude Code 原逻辑：time-based micro → cache-edit micro → session-memory → full（每一级都能拒绝，自动下探到下一级）
4. 防递归保护：压缩本身调用 LLM 时会带 `querySource: 'compact' | 'session_memory'`，中间件检测到后跳过 `autoCompact`
5. 熔断器：连续压缩失败 `maxConsecutiveCompactionFailures`（默认 3）次后本 session 停止自动压缩

### 测试约定

- 每个 `src/<module>.ts` 通常对应 `tests/<module>.test.ts`
- 有些模块有 `*-extra.test.ts` 扩展用例和 `coverage-final.test.ts` 收尾覆盖
- `tests/index.test.ts` 确保 `src/index.ts` 导出面稳定
- 修改 `src/` 后务必跑对应的测试，而不是只靠 `typecheck`

## 修改代码时的注意点

- **不要在 src 内新建未导出的顶层文件**——公共 API 由 `src/index.ts` 决定，新模块需同时导出
- **`exactOptionalPropertyTypes: true`**：可选字段赋值要显式 `| undefined`，不能用 `field?: T` 的隐式 undefined
- **ESM only**：内部 import 必须带 `.js` 扩展名（即便源文件是 `.ts`），这是 NodeNext 模块解析要求
- **压缩策略改动需同时更新 coordinator 的注释**——三级优先级是复现 Claude Code 语义，不是随意选择
- 遥测事件类型集中在 `src/telemetry/events.ts`，新增压缩类型时要同步新事件类型

## 当前分支状态

主分支 `main`，最近提交为 `f71292f feat: initial release — Tokamak context window manager`。本次工作会话的 working tree 有若干 `src/` 与 `tests/` 的改动待审阅。
