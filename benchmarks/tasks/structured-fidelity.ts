import type { NormalizedMessage } from '../../src/types/message.js'
import type { BenchmarkSample } from '../harness/types.js'

/**
 * Structured Fidelity 基准任务。
 *
 * 这个任务专门用来暴露"抽取式记忆"策略（Mem0、LangChain SummaryBufferMemory 等）
 * 的一个典型失败模式：它们把对话压缩成"事实"而丢失原文 —— 一旦需要某个字段的
 * 精确值（端口号、哈希、函数签名），抽取式策略往往答不出来。
 *
 * Tokamak 的压缩策略保留原文片段，理论上在这种"逐字保真"任务上应当保持优势。
 *
 * 两个变体：
 *   - buildJsonRecallSamples  —— 在对话里埋一段 JSON 配置，问某字段的精确值
 *   - buildCodeSignatureSamples —— 在对话里埋一段 TypeScript，问某函数的精确签名
 */

export interface StructuredFidelityOptions {
  sampleCount: number
  /** 目标消息前后各插入多少条填充消息 */
  fillerMessages: number
  /** 每条填充消息的大致字符数 */
  charsPerFiller: number
  /** 可选：确定性 RNG seed */
  seed?: number
}

// ---------------------------------------------------------------------------
// 确定性 RNG（与 needle.ts 保持一致）
// ---------------------------------------------------------------------------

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

function pick<T>(rand: () => number, pool: readonly T[]): T {
  if (pool.length === 0) throw new Error('pick(): empty pool')
  const idx = Math.floor(rand() * pool.length) % pool.length
  // noUncheckedIndexedAccess 下需要显式断言非空
  const value = pool[idx]
  if (value === undefined) throw new Error('pick(): out of range')
  return value
}

function pickInt(rand: () => number, minInclusive: number, maxInclusive: number): number {
  return Math.floor(rand() * (maxInclusive - minInclusive + 1)) + minInclusive
}

// ---------------------------------------------------------------------------
// 填充语料
// ---------------------------------------------------------------------------

const FILLER_SENTENCES: readonly string[] = [
  'The team discussed the quarterly roadmap and agreed to revisit scope next sprint.',
  'Engineering mentioned the refactor was on track and should land before the freeze.',
  'Product pointed out that onboarding metrics have improved since the last release.',
  'We reviewed the incident postmortem and captured three action items for the platform team.',
  'The design review went smoothly; only minor copy changes were requested.',
  'Marketing wants to coordinate the launch announcement with the partner blog post.',
  'QA flagged a flaky test in the checkout suite that needs investigation this week.',
  'The SRE on-call summary showed no customer-impacting incidents over the weekend.',
  'Customer support shared a handful of edge cases seen in enterprise accounts.',
  'Finance asked for a rough estimate of infrastructure spend for the next quarter.',
  'Legal confirmed the updated terms of service are ready for review by leadership.',
  'The data team finished the migration off the legacy warehouse ahead of schedule.',
  'Security completed the annual access audit and found two stale service accounts.',
  'The mobile team is still blocked on a provisioning profile from the Apple portal.',
  'HR scheduled the next all-hands for Thursday and asked for agenda items by noon.',
  'Docs have been updated to reflect the new configuration options introduced last week.',
  'The analytics dashboard now shows the new retention cohorts broken down by plan.',
  'We agreed to defer the rename until after the upcoming customer demo on Friday.',
  'Recruiting is close to filling the last two backend openings on the platform team.',
  'The new office printer still refuses to speak to the guest network, to nobody\'s surprise.',
]

function buildFiller(rand: () => number, targetChars: number): string {
  // 拼接若干随机句子直到达到目标字符数
  const parts: string[] = []
  let total = 0
  while (total < targetChars) {
    const s = pick(rand, FILLER_SENTENCES)
    parts.push(s)
    total += s.length + 1
  }
  return parts.join(' ')
}

// ---------------------------------------------------------------------------
// Variant A —— JSON 配置召回
// ---------------------------------------------------------------------------

interface JsonSchemaLeaf {
  /** 相对根的 dotted path，例如 "database.primary.port" */
  path: string
  /** 候选值池；选中的值会被塞进对应位置并作为 expected */
  values: readonly string[]
}

interface JsonSchemaSpec {
  name: string
  /** 描述用的标签，例如 "database config" */
  label: string
  /** 构造一个"骨架"对象，所有 leaf path 都会被填进去 */
  scaffold: () => Record<string, unknown>
  /** 可被问到的 leaf 集合 */
  leaves: readonly JsonSchemaLeaf[]
}

// ~10 个真实感 JSON schema。每个 scaffold 都会被灌入 20 个左右字段。
const JSON_SCHEMAS: readonly JsonSchemaSpec[] = [
  {
    name: 'database-yaml',
    label: 'database config',
    scaffold: () => ({
      database: {
        primary: {
          host: 'db-primary.internal',
          port: 5432,
          user: 'tokamak_app',
          password: 'REDACTED',
          sslMode: 'verify-full',
          poolSize: 32,
        },
        replica: {
          host: 'db-replica.internal',
          port: 5432,
          lagThresholdMs: 250,
          poolSize: 16,
        },
        backup: {
          schedule: '0 3 * * *',
          retentionDays: 30,
          bucket: 's3://tokamak-backups/prod',
        },
      },
      features: {
        autoFailover: true,
        readFromReplica: true,
        queryTimeoutMs: 8000,
      },
      telemetry: {
        statsdHost: 'statsd.internal',
        statsdPort: 8125,
        sampleRate: 0.25,
      },
    }),
    leaves: [
      { path: 'database.primary.host', values: ['tokamak-prod-01.internal', 'pg-primary-eu.internal', 'db-alpha.shard-3.internal'] },
      { path: 'database.primary.port', values: ['5432', '6432', '54329'] },
      { path: 'database.primary.user', values: ['tokamak_rw', 'svc_app_writer', 'prod_pg_user'] },
      { path: 'database.primary.sslMode', values: ['verify-full', 'require', 'verify-ca'] },
      { path: 'database.primary.poolSize', values: ['16', '48', '128'] },
      { path: 'database.replica.lagThresholdMs', values: ['150', '500', '1200'] },
      { path: 'database.backup.schedule', values: ['0 2 * * *', '15 4 * * 1-5', '30 23 * * 0'] },
      { path: 'database.backup.bucket', values: ['s3://tokamak-backups/eu-west', 's3://tokamak-archive/cold', 'gs://tokamak-backup-prod'] },
      { path: 'features.queryTimeoutMs', values: ['2500', '15000', '45000'] },
      { path: 'telemetry.statsdHost', values: ['statsd-agg.internal', 'metrics.observability.svc', 'dogstatsd.local'] },
    ],
  },
  {
    name: 'redis-config',
    label: 'redis config',
    scaffold: () => ({
      redis: {
        master: {
          host: 'redis-master.internal',
          port: 6379,
          db: 0,
          password: 'REDACTED',
        },
        sentinel: {
          name: 'tokamak-cache',
          nodes: ['sentinel-1:26379', 'sentinel-2:26379', 'sentinel-3:26379'],
          quorum: 2,
        },
        pool: {
          maxSize: 50,
          idleTimeoutMs: 30000,
          connectTimeoutMs: 5000,
        },
        keyspace: {
          prefix: 'tk:prod:',
          defaultTtlSeconds: 3600,
          evictionPolicy: 'allkeys-lru',
        },
      },
    }),
    leaves: [
      { path: 'redis.master.host', values: ['redis-a.cache.internal', 'rds-master-eu.svc', 'cache-prod-0.internal'] },
      { path: 'redis.master.port', values: ['6379', '6380', '16379'] },
      { path: 'redis.master.db', values: ['0', '3', '11'] },
      { path: 'redis.sentinel.name', values: ['tokamak-cache-eu', 'tokamak-prod-sentinels', 'cache-cluster-alpha'] },
      { path: 'redis.sentinel.quorum', values: ['2', '3', '5'] },
      { path: 'redis.pool.maxSize', values: ['25', '100', '256'] },
      { path: 'redis.pool.idleTimeoutMs', values: ['15000', '45000', '60000'] },
      { path: 'redis.keyspace.prefix', values: ['tk:eu:', 'cache:prod:v2:', 'app:session:'] },
      { path: 'redis.keyspace.defaultTtlSeconds', values: ['900', '7200', '86400'] },
      { path: 'redis.keyspace.evictionPolicy', values: ['allkeys-lfu', 'volatile-ttl', 'noeviction'] },
    ],
  },
  {
    name: 'kafka-config',
    label: 'kafka config',
    scaffold: () => ({
      kafka: {
        bootstrap: {
          servers: 'kafka-0:9092,kafka-1:9092,kafka-2:9092',
          clientId: 'tokamak-producer',
        },
        producer: {
          acks: 'all',
          compressionType: 'lz4',
          lingerMs: 10,
          batchSize: 16384,
        },
        consumer: {
          groupId: 'tokamak-ingest-group',
          autoOffsetReset: 'earliest',
          enableAutoCommit: false,
          maxPollRecords: 500,
        },
        topics: {
          events: 'tokamak.events.v3',
          audit: 'tokamak.audit.v1',
          dlq: 'tokamak.events.dlq',
        },
      },
    }),
    leaves: [
      { path: 'kafka.bootstrap.servers', values: ['broker-eu-1:9092,broker-eu-2:9092', 'kafka-internal.svc:9093', 'kfk-0.prod:9092,kfk-1.prod:9092'] },
      { path: 'kafka.bootstrap.clientId', values: ['tokamak-ingest-prod', 'svc-events-writer', 'ingest-shard-7'] },
      { path: 'kafka.producer.acks', values: ['all', '1', '0'] },
      { path: 'kafka.producer.compressionType', values: ['zstd', 'snappy', 'gzip'] },
      { path: 'kafka.producer.lingerMs', values: ['5', '25', '100'] },
      { path: 'kafka.producer.batchSize', values: ['8192', '32768', '65536'] },
      { path: 'kafka.consumer.groupId', values: ['tokamak-events-eu', 'ingest-consumer-v4', 'audit-replay-group'] },
      { path: 'kafka.consumer.maxPollRecords', values: ['100', '1000', '2500'] },
      { path: 'kafka.topics.events', values: ['tokamak.events.v4', 'events.prod.eu', 'ingest.topic.alpha'] },
      { path: 'kafka.topics.dlq', values: ['tokamak.dlq.v2', 'events.failed.retry', 'dlq.ingest.prod'] },
    ],
  },
  {
    name: 'api-gateway',
    label: 'api gateway config',
    scaffold: () => ({
      gateway: {
        listen: {
          host: '0.0.0.0',
          port: 8443,
          tlsCert: '/etc/tokamak/tls/cert.pem',
          tlsKey: '/etc/tokamak/tls/key.pem',
        },
        upstream: {
          service: 'tokamak-api.internal',
          port: 8080,
          healthCheckPath: '/healthz',
          timeoutMs: 12000,
        },
        rateLimit: {
          requestsPerMinute: 1200,
          burstSize: 80,
          strategy: 'sliding-window',
        },
        auth: {
          jwksUrl: 'https://auth.tokamak.io/.well-known/jwks.json',
          audience: 'tokamak-api',
          issuer: 'https://auth.tokamak.io/',
        },
      },
    }),
    leaves: [
      { path: 'gateway.listen.port', values: ['8443', '9443', '10443'] },
      { path: 'gateway.listen.tlsCert', values: ['/etc/ssl/tokamak-prod.pem', '/var/run/secrets/tls/cert.pem', '/opt/tokamak/tls/fullchain.pem'] },
      { path: 'gateway.upstream.service', values: ['api-internal.tokamak.svc', 'backend-eu-west.internal', 'tokamak-core.mesh.local'] },
      { path: 'gateway.upstream.port', values: ['8080', '9090', '3000'] },
      { path: 'gateway.upstream.healthCheckPath', values: ['/status/live', '/internal/health', '/ping'] },
      { path: 'gateway.upstream.timeoutMs', values: ['5000', '20000', '60000'] },
      { path: 'gateway.rateLimit.requestsPerMinute', values: ['600', '3000', '10000'] },
      { path: 'gateway.rateLimit.burstSize', values: ['40', '120', '250'] },
      { path: 'gateway.auth.jwksUrl', values: ['https://id.tokamak.io/jwks', 'https://sso.internal/.well-known/jwks', 'https://auth-eu.tokamak.io/keys'] },
      { path: 'gateway.auth.audience', values: ['tokamak-internal', 'api.tokamak.prod', 'tokamak-mobile'] },
    ],
  },
  {
    name: 'object-storage',
    label: 'object storage config',
    scaffold: () => ({
      storage: {
        provider: 's3',
        region: 'us-east-1',
        bucket: 'tokamak-artifacts',
        endpoint: 'https://s3.amazonaws.com',
        pathStyle: false,
        credentials: {
          accessKeyId: 'AKIA_REDACTED',
          secretAccessKey: 'REDACTED',
        },
        encryption: {
          enabled: true,
          kmsKeyId: 'arn:aws:kms:us-east-1:123:key/abc',
          algorithm: 'AES256',
        },
      },
    }),
    leaves: [
      { path: 'storage.region', values: ['eu-west-2', 'ap-northeast-1', 'us-west-2'] },
      { path: 'storage.bucket', values: ['tokamak-prod-eu', 'tk-artifacts-cold', 'tokamak-backups-2026'] },
      { path: 'storage.endpoint', values: ['https://s3.eu-central-1.amazonaws.com', 'https://minio.internal:9000', 'https://storage.googleapis.com'] },
      { path: 'storage.provider', values: ['gcs', 'minio', 'r2'] },
      { path: 'storage.credentials.accessKeyId', values: ['AKIAEXAMPLE0001', 'AKIATOKAMAKEU', 'AKIA7GT4Z9K0PR'] },
      { path: 'storage.encryption.kmsKeyId', values: ['arn:aws:kms:eu-west-1:999:key/xyz', 'projects/tokamak/locations/global/keyRings/a/cryptoKeys/b', 'alias/tokamak-prod'] },
      { path: 'storage.encryption.algorithm', values: ['aws:kms', 'AES256', 'ChaCha20-Poly1305'] },
    ],
  },
  {
    name: 'feature-flags',
    label: 'feature flags config',
    scaffold: () => ({
      featureFlags: {
        provider: 'launchdarkly',
        sdkKey: 'sdk-REDACTED',
        pollIntervalMs: 30000,
        flags: {
          compactionV2: true,
          adaptiveBudget: false,
          semanticDedup: true,
          asyncCompaction: true,
        },
        segments: {
          internal: 'staff@tokamak.io',
          beta: 'beta-users-2026',
          canary: 'canary-cohort-a',
        },
      },
    }),
    leaves: [
      { path: 'featureFlags.provider', values: ['unleash', 'statsig', 'flipt'] },
      { path: 'featureFlags.sdkKey', values: ['sdk-a1b2c3-prod', 'sdk-eu-west-xyz', 'sdk-internal-dev-42'] },
      { path: 'featureFlags.pollIntervalMs', values: ['5000', '60000', '120000'] },
      { path: 'featureFlags.segments.internal', values: ['staff@tokamak-internal.io', 'eng-all@tokamak.io', 'ops@tokamak.io'] },
      { path: 'featureFlags.segments.beta', values: ['beta-cohort-q2', 'early-access-2026', 'design-partners'] },
      { path: 'featureFlags.segments.canary', values: ['canary-wave-b', 'canary-eu-1pct', 'canary-jp'] },
    ],
  },
  {
    name: 'observability',
    label: 'observability config',
    scaffold: () => ({
      observability: {
        tracing: {
          exporter: 'otlp',
          endpoint: 'https://otel.tokamak.io:4318',
          sampleRate: 0.1,
          serviceName: 'tokamak-api',
        },
        metrics: {
          exporter: 'prometheus',
          scrapePath: '/metrics',
          port: 9464,
        },
        logging: {
          level: 'info',
          format: 'json',
          destination: 'stdout',
        },
      },
    }),
    leaves: [
      { path: 'observability.tracing.endpoint', values: ['https://tempo.internal:4317', 'https://honeycomb.io/v1/traces', 'https://otel-eu.tokamak.io:4318'] },
      { path: 'observability.tracing.sampleRate', values: ['0.01', '0.25', '1.0'] },
      { path: 'observability.tracing.serviceName', values: ['tokamak-ingest', 'tokamak-gateway', 'tokamak-worker'] },
      { path: 'observability.metrics.port', values: ['9090', '9100', '9464'] },
      { path: 'observability.metrics.scrapePath', values: ['/prom', '/internal/metrics', '/metrics/v2'] },
      { path: 'observability.logging.level', values: ['debug', 'warn', 'error'] },
      { path: 'observability.logging.format', values: ['logfmt', 'json', 'pretty'] },
    ],
  },
  {
    name: 'oauth-client',
    label: 'oauth client config',
    scaffold: () => ({
      oauth: {
        clientId: 'tokamak-web',
        clientSecret: 'REDACTED',
        authorizeUrl: 'https://auth.tokamak.io/authorize',
        tokenUrl: 'https://auth.tokamak.io/oauth/token',
        redirectUri: 'https://app.tokamak.io/callback',
        scopes: ['openid', 'profile', 'email'],
        grantType: 'authorization_code',
      },
    }),
    leaves: [
      { path: 'oauth.clientId', values: ['tokamak-mobile', 'tokamak-cli', 'tokamak-dashboard'] },
      { path: 'oauth.authorizeUrl', values: ['https://id.tokamak.io/oauth2/authorize', 'https://sso.internal/authorize', 'https://auth-eu.tokamak.io/authorize'] },
      { path: 'oauth.tokenUrl', values: ['https://id.tokamak.io/oauth2/token', 'https://sso.internal/oauth/token', 'https://auth-eu.tokamak.io/token'] },
      { path: 'oauth.redirectUri', values: ['https://dashboard.tokamak.io/oauth/callback', 'tokamak://auth/callback', 'http://localhost:3000/callback'] },
      { path: 'oauth.grantType', values: ['client_credentials', 'refresh_token', 'device_code'] },
    ],
  },
  {
    name: 'job-scheduler',
    label: 'job scheduler config',
    scaffold: () => ({
      scheduler: {
        backend: 'temporal',
        namespace: 'tokamak-prod',
        taskQueue: 'tokamak-default',
        workerConcurrency: 20,
        workflow: {
          executionTimeoutMs: 3600000,
          runTimeoutMs: 900000,
          taskTimeoutMs: 60000,
        },
        retries: {
          initialIntervalMs: 1000,
          maximumAttempts: 5,
          backoffCoefficient: 2.0,
        },
      },
    }),
    leaves: [
      { path: 'scheduler.backend', values: ['bullmq', 'sidekiq', 'cadence'] },
      { path: 'scheduler.namespace', values: ['tokamak-eu', 'tokamak-staging', 'tokamak-internal'] },
      { path: 'scheduler.taskQueue', values: ['tokamak-priority', 'tokamak-ingest-hot', 'tokamak-cold-batch'] },
      { path: 'scheduler.workerConcurrency', values: ['8', '50', '128'] },
      { path: 'scheduler.workflow.executionTimeoutMs', values: ['1800000', '7200000', '86400000'] },
      { path: 'scheduler.retries.initialIntervalMs', values: ['500', '2500', '10000'] },
      { path: 'scheduler.retries.maximumAttempts', values: ['3', '8', '15'] },
      { path: 'scheduler.retries.backoffCoefficient', values: ['1.5', '3.0', '4.0'] },
    ],
  },
  {
    name: 'email-smtp',
    label: 'smtp config',
    scaffold: () => ({
      email: {
        smtp: {
          host: 'smtp.tokamak.io',
          port: 587,
          user: 'notifications@tokamak.io',
          password: 'REDACTED',
          secure: true,
        },
        defaults: {
          from: 'Tokamak <noreply@tokamak.io>',
          replyTo: 'support@tokamak.io',
          bounceHandler: 'bounces@tokamak.io',
        },
        rateLimit: {
          perSecond: 20,
          perMinute: 600,
        },
      },
    }),
    leaves: [
      { path: 'email.smtp.host', values: ['smtp.sendgrid.net', 'email-smtp.us-east-1.amazonaws.com', 'smtp.postmarkapp.com'] },
      { path: 'email.smtp.port', values: ['25', '465', '2525'] },
      { path: 'email.smtp.user', values: ['apikey', 'ops@tokamak.io', 'smtp-user-prod-01'] },
      { path: 'email.defaults.from', values: ['Tokamak Team <team@tokamak.io>', 'no-reply@tokamak.io', 'alerts@tokamak.io'] },
      { path: 'email.defaults.replyTo', values: ['hello@tokamak.io', 'feedback@tokamak.io', 'help@tokamak.io'] },
      { path: 'email.rateLimit.perSecond', values: ['5', '50', '100'] },
      { path: 'email.rateLimit.perMinute', values: ['200', '1500', '5000'] },
    ],
  },
] as const

/**
 * 把一个 dotted path 的值设置到嵌套对象里。
 * 例如 setPath(obj, "database.primary.port", "6543")
 */
function setPath(root: Record<string, unknown>, path: string, value: string): void {
  const parts = path.split('.')
  let node: Record<string, unknown> = root
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i]
    if (key === undefined) return
    const next = node[key]
    if (next && typeof next === 'object' && !Array.isArray(next)) {
      node = next as Record<string, unknown>
    } else {
      const created: Record<string, unknown> = {}
      node[key] = created
      node = created
    }
  }
  const last = parts[parts.length - 1]
  if (last === undefined) return
  // 尝试保留数字类型：如果原值是数字且 value 看起来像数字，就存 Number
  const existing = node[last]
  if (typeof existing === 'number' && /^-?\d+(\.\d+)?$/.test(value)) {
    node[last] = Number(value)
  } else {
    node[last] = value
  }
}

export function buildJsonRecallSamples(opts: StructuredFidelityOptions): BenchmarkSample[] {
  const rand = mulberry32(opts.seed ?? 1337)
  const samples: BenchmarkSample[] = []

  for (let i = 0; i < opts.sampleCount; i++) {
    const schema = pick(rand, JSON_SCHEMAS)
    const leaf = pick(rand, schema.leaves)
    const value = pick(rand, leaf.values)

    const configObject = schema.scaffold()
    setPath(configObject, leaf.path, value)
    const jsonBlob = JSON.stringify(configObject, null, 2)

    const sampleId = `json-recall-${i}`
    const messages: NormalizedMessage[] = []
    let msgIdx = 0

    const pushMsg = (role: 'user' | 'assistant', content: string): void => {
      messages.push({
        uuid: `${sampleId}-${msgIdx++}`,
        role,
        content,
        timestamp: new Date(1_700_000_000_000 + msgIdx * 60_000),
      })
    }

    // 前置填充
    for (let j = 0; j < opts.fillerMessages; j++) {
      pushMsg(j % 2 === 0 ? 'user' : 'assistant', buildFiller(rand, opts.charsPerFiller))
    }

    // 目标消息：用户贴出配置，助手确认收到
    pushMsg(
      'user',
      `Here is the current ${schema.label} we're running in production. Please keep it in mind for the rest of this session.\n\n\`\`\`json\n${jsonBlob}\n\`\`\``,
    )
    pushMsg(
      'assistant',
      `Got it, I've noted the ${schema.label}. Let me know what you'd like to check against it.`,
    )

    // 后置填充
    for (let j = 0; j < opts.fillerMessages; j++) {
      pushMsg(j % 2 === 0 ? 'user' : 'assistant', buildFiller(rand, opts.charsPerFiller))
    }

    // 最终问题
    const question = `Looking back at the ${schema.label} I pasted earlier, what is the exact value of \`${leaf.path}\`? Reply with just the value.`
    pushMsg('user', question)

    samples.push({
      id: sampleId,
      messages,
      expected: value,
      meta: {
        schema: schema.name,
        targetPath: leaf.path,
        question,
        variant: 'json-recall',
        targetMessageIndex: opts.fillerMessages,
      },
    })
  }

  return samples
}

// ---------------------------------------------------------------------------
// Variant B —— 代码函数签名召回
// ---------------------------------------------------------------------------

interface CodeModuleSpec {
  name: string
  /** 目标函数在这个模块里的"名字 -> 完整签名行"映射候选。 */
  targets: readonly { functionName: string; signature: string }[]
  /** 伴随的其它函数、interface、type 声明（营造上下文噪音） */
  extras: readonly string[]
}

// ~10 个真实感 TypeScript 模块。每个模块有多个可被选作 target 的函数签名。
const CODE_MODULES: readonly CodeModuleSpec[] = [
  {
    name: 'orders-service',
    targets: [
      { functionName: 'processOrderRefund', signature: 'export function processOrderRefund(orderId: string, amount: number, reason: RefundReason): Promise<RefundResult>' },
      { functionName: 'cancelPendingOrder', signature: 'export async function cancelPendingOrder(orderId: string, actor: StaffUser): Promise<void>' },
      { functionName: 'applyPromoCode', signature: 'export function applyPromoCode(cart: Cart, code: string, now: Date): Cart' },
    ],
    extras: [
      'export interface RefundResult { refundId: string; status: "pending" | "completed" | "failed"; amountCents: number }',
      'export type RefundReason = "customer_request" | "fraud" | "duplicate" | "defective"',
      'export interface Cart { items: CartItem[]; subtotalCents: number; discountCents: number; currency: string }',
      'export interface CartItem { sku: string; quantity: number; unitPriceCents: number }',
      'export interface StaffUser { id: string; email: string; role: "agent" | "manager" | "admin" }',
    ],
  },
  {
    name: 'auth-service',
    targets: [
      { functionName: 'issueAccessToken', signature: 'export async function issueAccessToken(userId: string, scopes: readonly string[], ttlSeconds: number): Promise<TokenPair>' },
      { functionName: 'revokeSession', signature: 'export function revokeSession(sessionId: string, reason: SessionRevokeReason): Promise<void>' },
      { functionName: 'verifyJwt', signature: 'export function verifyJwt(token: string, jwks: JwksCache): Promise<JwtPayload>' },
    ],
    extras: [
      'export interface TokenPair { accessToken: string; refreshToken: string; expiresAt: number }',
      'export type SessionRevokeReason = "user_logout" | "security_event" | "expired" | "admin_action"',
      'export interface JwksCache { get(kid: string): Promise<CryptoKey | null>; refresh(): Promise<void> }',
      'export interface JwtPayload { sub: string; aud: string; exp: number; iat: number; scopes: string[] }',
    ],
  },
  {
    name: 'billing-service',
    targets: [
      { functionName: 'chargeInvoice', signature: 'export async function chargeInvoice(invoice: Invoice, paymentMethodId: string): Promise<ChargeOutcome>' },
      { functionName: 'generateInvoicePdf', signature: 'export function generateInvoicePdf(invoice: Invoice, template: PdfTemplate): Promise<Buffer>' },
      { functionName: 'computeProratedAmount', signature: 'export function computeProratedAmount(plan: Plan, startedAt: Date, cancelledAt: Date): number' },
    ],
    extras: [
      'export interface Invoice { id: string; customerId: string; lineItems: LineItem[]; totalCents: number; currency: string }',
      'export interface LineItem { description: string; quantity: number; unitPriceCents: number }',
      'export type ChargeOutcome = { status: "succeeded"; chargeId: string } | { status: "failed"; reason: string }',
      'export interface Plan { id: string; billingPeriod: "monthly" | "annual"; priceCents: number }',
      'export type PdfTemplate = "classic" | "minimal" | "enterprise"',
    ],
  },
  {
    name: 'search-service',
    targets: [
      { functionName: 'executeHybridSearch', signature: 'export async function executeHybridSearch(query: string, filters: SearchFilters, limit: number): Promise<SearchHit[]>' },
      { functionName: 'buildQueryVector', signature: 'export function buildQueryVector(query: string, embedder: Embedder): Promise<Float32Array>' },
      { functionName: 'rerankResults', signature: 'export function rerankResults(hits: readonly SearchHit[], strategy: RerankStrategy): SearchHit[]' },
    ],
    extras: [
      'export interface SearchFilters { tags?: readonly string[]; createdAfter?: Date; language?: string }',
      'export interface SearchHit { id: string; score: number; document: IndexedDocument }',
      'export interface IndexedDocument { id: string; title: string; body: string; tags: string[] }',
      'export interface Embedder { embed(text: string): Promise<Float32Array>; dim: number }',
      'export type RerankStrategy = "cross-encoder" | "rrf" | "linear"',
    ],
  },
  {
    name: 'notifications-service',
    targets: [
      { functionName: 'dispatchNotification', signature: 'export async function dispatchNotification(userId: string, template: NotificationTemplate, payload: Record<string, unknown>): Promise<DispatchReceipt>' },
      { functionName: 'scheduleDigest', signature: 'export function scheduleDigest(userId: string, frequency: DigestFrequency, timezone: string): Promise<void>' },
      { functionName: 'unsubscribeUser', signature: 'export function unsubscribeUser(userId: string, channel: NotificationChannel): Promise<boolean>' },
    ],
    extras: [
      'export interface NotificationTemplate { id: string; channel: NotificationChannel; subject?: string; body: string }',
      'export type NotificationChannel = "email" | "sms" | "push" | "in_app"',
      'export interface DispatchReceipt { id: string; deliveredAt: Date | null; status: "queued" | "sent" | "failed" }',
      'export type DigestFrequency = "daily" | "weekly" | "monthly"',
    ],
  },
  {
    name: 'inventory-service',
    targets: [
      { functionName: 'reserveStock', signature: 'export async function reserveStock(sku: string, quantity: number, warehouseId: string): Promise<StockReservation>' },
      { functionName: 'releaseReservation', signature: 'export function releaseReservation(reservationId: string): Promise<void>' },
      { functionName: 'adjustStockLevel', signature: 'export function adjustStockLevel(sku: string, delta: number, reason: StockAdjustmentReason): Promise<StockLevel>' },
    ],
    extras: [
      'export interface StockReservation { id: string; sku: string; quantity: number; expiresAt: Date }',
      'export interface StockLevel { sku: string; warehouseId: string; onHand: number; reserved: number }',
      'export type StockAdjustmentReason = "sale" | "return" | "damage" | "audit" | "transfer"',
    ],
  },
  {
    name: 'analytics-service',
    targets: [
      { functionName: 'trackEvent', signature: 'export function trackEvent(name: string, properties: Record<string, unknown>, context?: EventContext): void' },
      { functionName: 'flushEventQueue', signature: 'export async function flushEventQueue(timeoutMs: number): Promise<FlushReport>' },
      { functionName: 'identifyUser', signature: 'export function identifyUser(userId: string, traits: UserTraits): void' },
    ],
    extras: [
      'export interface EventContext { sessionId: string; userAgent?: string; ip?: string }',
      'export interface FlushReport { sent: number; dropped: number; durationMs: number }',
      'export interface UserTraits { email?: string; plan?: string; createdAt?: Date; [key: string]: unknown }',
    ],
  },
  {
    name: 'file-service',
    targets: [
      { functionName: 'uploadFile', signature: 'export async function uploadFile(stream: ReadableStream<Uint8Array>, metadata: FileMetadata): Promise<UploadResult>' },
      { functionName: 'generateSignedUrl', signature: 'export function generateSignedUrl(key: string, expiresInSeconds: number, method: "GET" | "PUT"): Promise<string>' },
      { functionName: 'deleteFile', signature: 'export function deleteFile(key: string, options?: DeleteOptions): Promise<void>' },
    ],
    extras: [
      'export interface FileMetadata { filename: string; contentType: string; ownerId: string; tags?: string[] }',
      'export interface UploadResult { key: string; etag: string; sizeBytes: number }',
      'export interface DeleteOptions { versionId?: string; softDelete?: boolean }',
    ],
  },
  {
    name: 'chat-service',
    targets: [
      { functionName: 'postMessage', signature: 'export async function postMessage(channelId: string, author: ChatUser, body: string): Promise<ChatMessage>' },
      { functionName: 'editMessage', signature: 'export function editMessage(messageId: string, newBody: string, editor: ChatUser): Promise<ChatMessage>' },
      { functionName: 'reactToMessage', signature: 'export function reactToMessage(messageId: string, emoji: string, user: ChatUser): Promise<void>' },
    ],
    extras: [
      'export interface ChatUser { id: string; displayName: string; avatarUrl?: string }',
      'export interface ChatMessage { id: string; channelId: string; authorId: string; body: string; createdAt: Date; editedAt?: Date }',
    ],
  },
  {
    name: 'pipeline-service',
    targets: [
      { functionName: 'runPipeline', signature: 'export async function runPipeline(pipelineId: string, input: PipelineInput, options: RunOptions): Promise<PipelineRun>' },
      { functionName: 'abortPipelineRun', signature: 'export function abortPipelineRun(runId: string, reason: string): Promise<void>' },
      { functionName: 'replayPipelineRun', signature: 'export function replayPipelineRun(runId: string, overrides?: Partial<PipelineInput>): Promise<PipelineRun>' },
    ],
    extras: [
      'export interface PipelineInput { source: string; parameters: Record<string, unknown> }',
      'export interface RunOptions { priority: "low" | "normal" | "high"; dryRun?: boolean; timeoutMs?: number }',
      'export interface PipelineRun { id: string; pipelineId: string; status: RunStatus; startedAt: Date; finishedAt?: Date }',
      'export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "aborted"',
    ],
  },
] as const

/**
 * 渲染一个"看起来像真 TypeScript 源文件"的字符串：把所有 extras + 所有 targets 都
 * 塞进去，然后在每个函数签名后面加个 `{ /* ... *\/ }` 让它看起来完整。
 */
function renderCodeModule(mod: CodeModuleSpec): string {
  const lines: string[] = []
  lines.push(`// ${mod.name}.ts — tokamak service module`)
  lines.push('')
  for (const extra of mod.extras) {
    lines.push(extra)
    lines.push('')
  }
  for (const target of mod.targets) {
    lines.push(`${target.signature} {`)
    lines.push('  // ... implementation elided')
    lines.push('  throw new Error("not implemented")')
    lines.push('}')
    lines.push('')
  }
  return lines.join('\n')
}

export function buildCodeSignatureSamples(opts: StructuredFidelityOptions): BenchmarkSample[] {
  const rand = mulberry32((opts.seed ?? 1337) ^ 0x9e3779b9)
  const samples: BenchmarkSample[] = []

  for (let i = 0; i < opts.sampleCount; i++) {
    const mod = pick(rand, CODE_MODULES)
    const targetIdx = pickInt(rand, 0, mod.targets.length - 1)
    const target = mod.targets[targetIdx]
    if (target === undefined) continue

    const source = renderCodeModule(mod)

    const sampleId = `code-sig-${i}`
    const messages: NormalizedMessage[] = []
    let msgIdx = 0

    const pushMsg = (role: 'user' | 'assistant', content: string): void => {
      messages.push({
        uuid: `${sampleId}-${msgIdx++}`,
        role,
        content,
        timestamp: new Date(1_700_000_000_000 + msgIdx * 60_000),
      })
    }

    // 前置填充
    for (let j = 0; j < opts.fillerMessages; j++) {
      pushMsg(j % 2 === 0 ? 'user' : 'assistant', buildFiller(rand, opts.charsPerFiller))
    }

    // 目标消息：用户贴出源文件，助手确认
    pushMsg(
      'user',
      `Here's the current \`${mod.name}.ts\` module from our codebase. Please keep it in context for the rest of the conversation.\n\n\`\`\`ts\n${source}\n\`\`\``,
    )
    pushMsg(
      'assistant',
      `Thanks — I have the ${mod.name} module in context. Let me know what you'd like to know about it.`,
    )

    // 后置填充
    for (let j = 0; j < opts.fillerMessages; j++) {
      pushMsg(j % 2 === 0 ? 'user' : 'assistant', buildFiller(rand, opts.charsPerFiller))
    }

    // 最终问题
    const question = `Looking back at the \`${mod.name}.ts\` file I pasted earlier, what is the exact full signature line of the function \`${target.functionName}\`? Reply with just the signature line, verbatim, no code fences.`
    pushMsg('user', question)

    samples.push({
      id: sampleId,
      messages,
      expected: target.signature,
      meta: {
        module: mod.name,
        functionName: target.functionName,
        question,
        variant: 'code-signature',
        targetMessageIndex: opts.fillerMessages,
      },
    })
  }

  return samples
}
