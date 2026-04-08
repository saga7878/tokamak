# Tokamak

> Confine and compress LLM context like plasma in a magnetic field.
>
> 把 LLM 上下文像等离子体一样约束在磁场里——**语义感知递归压缩** + **三层 Prompt Cache 分区**的可插拔中间件。

Tokamak 是一个与 LLM 供应商无关的上下文窗口管理中间件。它把 Claude Code 里的 `autoCompactIfNeeded` 整套策略（时间微压缩 → cache-edit 微压缩 → 会话记忆压缩 → 全量压缩）抽象成一个库，再叠上 global / org / session 三层 prompt cache 分区的断点管理，让你在任何 LLM 之上都能获得接近原生 agent 的上下文体验。

## 特性

- **四级压缩策略，自动下探**：优先级从轻到重依次是 time-based micro → cache-edit micro → session-memory → full compact，每一级失败自动回退下一级，完全复现 Claude Code 的触发语义
- **三层 Prompt Cache 分区**：global / org / session 三种 scope 独立管理断点，配合稳定性分析器（`StabilityAnalyzer`）决定断点位置，最大化 cache 命中率
- **Cache break 检测**：Phase 1 记录 → Phase 2 检测，命中率异常下降自动触发回调
- **反应式回退**：遇到 `prompt_too_long` 错误时自动触发 `reactive-compact`，而不是让调用方自己兜底
- **压缩后重注入**：`PostCompactCleanupChain` + 文件/技能重注入，保证压缩不会丢工作上下文
- **供应商无关**：内置 `AnthropicAdapter` / `OpenAIAdapter`，自定义适配器继承 `BaseLLMAdapter` 即可；Anthropic / OpenAI SDK 是**可选** peer dep
- **可插拔 Compact Prompt 策略**：内置 `claudeCompactPromptStrategy`（与旧行为字节相等）和 `openaiCompactPromptStrategy`（针对 GPT 优化的 Markdown 版本）；通过 `CompactPromptStrategy` 接口支持自定义；`OpenAIAdapter` 默认使用 OpenAI 版 prompt，其它 adapter 默认 Claude 版
- **可选能力**：语义去重（需注入 embedder）、跨会话长期记忆（`InMemoryStore` / `FileStore`）、对话树分支、异步压缩调度器
- **严格类型**：TypeScript strict + `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess`
- **遥测友好**：所有压缩事件走 `TelemetryEmitter` 接口，默认 no-op，可接入任意 observability 栈

## 安装

```bash
pnpm add tokamak
# 按需安装 SDK（二选一或都不装都行）
pnpm add @anthropic-ai/sdk    # 使用 AnthropicAdapter
pnpm add openai                # 使用 OpenAIAdapter
```

> 要求 Node >= 18，ESM only。

## 快速上手

```typescript
import Anthropic from '@anthropic-ai/sdk'
import {
  ContextWindowManager,
  AnthropicAdapter,
  type NormalizedMessage,
} from 'tokamak'

const adapter = new AnthropicAdapter({
  client: new Anthropic(),
  model: 'claude-sonnet-4-6',
})

const manager = new ContextWindowManager({
  adapter,
  model: 'claude-sonnet-4-6',
  autoCompact: true,
  microCompact: {}, // 使用默认值
  compaction: {
    // sessionMemory / fullCompact / semanticDedup 等按需配置
  },
  onCompact: (before, after, type) => {
    console.log(`[compact:${type}] ${before} → ${after} tokens`)
  },
})

let history: NormalizedMessage[] = [/* ... */]

// 1) 调用 API 前：让中间件准备 messages
const { messages, wasCompacted, pendingCacheEdits } =
  await manager.prepareMessages(history, { sessionKey: 'user-42' })

// 2) 发起真正的 API 调用（用中间件返回的 messages）
const response = await adapter.client.messages.create({
  model: 'claude-sonnet-4-6',
  max_tokens: 4096,
  messages: messages as any,
  // 若 pendingCacheEdits 非空，按适配器要求附加到请求
})

// 3) 调用 API 后：把 usage 反馈给中间件
manager.afterApiCall('user-42', {
  inputTokens: response.usage.input_tokens,
  cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
  cacheCreationTokens: response.usage.cache_creation_input_tokens ?? 0,
  outputTokens: response.usage.output_tokens,
  timestamp: new Date(),
})
```

每一轮都走 `prepareMessages → 真实 API → afterApiCall` 三步，中间件会在需要时透明地插入 cache 断点或触发压缩。

## 架构

```
┌─────────────────────────────────────────────────────────┐
│                  ContextWindowManager                    │
│  prepareMessages()                        afterApiCall() │
└──────┬───────────────────┬──────────────────────┬────────┘
       │                   │                      │
       ▼                   ▼                      ▼
┌──────────────┐  ┌────────────────────┐  ┌────────────────┐
│ Compaction   │  │ Cache Partition    │  │ Token Counter  │
│ Coordinator  │  │  (global/org/      │  │   + Adaptive   │
│              │  │   session)         │  │    Budget      │
│  ├─ micro    │  │                    │  └────────────────┘
│  │  ├─ time  │  │  ├─ Break Detect   │
│  │  └─ cache │  │  └─ Stability      │
│  ├─ session- │  └────────────────────┘
│  │  memory   │
│  └─ full /   │
│     partial  │
└──────┬───────┘
       │
       ▼
┌──────────────────────────────────────┐
│ LLM Adapter (Anthropic / OpenAI /    │
│              BaseLLMAdapter 自定义)   │
└──────────────────────────────────────┘
```

压缩策略的完整优先级与触发条件见 [src/compaction/index.ts](src/compaction/index.ts) 中的 `CompactionCoordinator`。

## 核心模块

| 模块 | 作用 | 入口 |
|------|------|------|
| `middleware/` | 主中间件：`ContextWindowManager` | [src/middleware/context-manager.ts](src/middleware/context-manager.ts) |
| `compaction/` | 四级压缩协调器 | [src/compaction/index.ts](src/compaction/index.ts) |
| `cache/` | 三层 prompt cache 分区 + 断点检测 | [src/cache/partition-manager.ts](src/cache/partition-manager.ts) |
| `token/` | token 计数、估算、自适应预算 | [src/token/counter.ts](src/token/counter.ts) |
| `adapters/` | Anthropic / OpenAI 适配器 | [src/adapters/](src/adapters/) |
| `semantic/` | 可选语义去重 | [src/semantic/dedup-scorer.ts](src/semantic/dedup-scorer.ts) |
| `memory/` | 可选跨会话长期记忆 | [src/memory/memory-store.ts](src/memory/memory-store.ts) |
| `context/` | 对话树分支管理 | [src/context/conversation-tree.ts](src/context/conversation-tree.ts) |
| `telemetry/` | 遥测事件发射器 | [src/telemetry/events.ts](src/telemetry/events.ts) |

完整公开 API 见 [src/index.ts](src/index.ts)。

## 自定义适配器

```typescript
import { BaseLLMAdapter, type NormalizedMessage } from 'tokamak'

class MyAdapter extends BaseLLMAdapter {
  async countTokens(messages: NormalizedMessage[], systemPrompt?: string) {
    // 调用你的 LLM 供应商的 token 计数 API
  }

  async generateSummary(messages: NormalizedMessage[], opts) {
    // 调用你的 LLM 生成全量压缩摘要
  }
}
```

自定义适配器可通过 override `compactPromptStrategy` getter 声明自己的默认 prompt 策略：

```typescript
import {
  BaseLLMAdapter,
  openaiCompactPromptStrategy,
  type CompactPromptStrategy,
} from 'tokamak'

class MyAdapter extends BaseLLMAdapter {
  // ... 其它必需方法 ...

  override get compactPromptStrategy(): CompactPromptStrategy {
    return openaiCompactPromptStrategy  // 或你自己实现的 CompactPromptStrategy
  }
}
```

也可以在 `ContextWindowManager` 构造时通过 `compaction.promptStrategy` 指定协调器级别的默认策略。解析顺序（从高到低）：per-call → coordinator config → adapter default → Claude fallback。

```typescript
const manager = new ContextWindowManager({
  adapter,
  model: 'claude-sonnet-4-6',
  autoCompact: true,
  compaction: {
    promptStrategy: openaiCompactPromptStrategy,  // 协调器级别默认，覆盖 adapter 默认
  },
})
```

## 开发

```bash
pnpm install
pnpm test              # vitest run
pnpm test:watch
pnpm typecheck
pnpm build             # 产出 dist/
```

项目用 `pnpm@10`，TypeScript strict 模式 + ESM，内部 import 需带 `.js` 扩展名。

## License

尚未指定。

## 致谢

压缩策略的优先级与触发条件参考并复现了 Anthropic Claude Code 的 `autoCompactIfNeeded` 行为。
