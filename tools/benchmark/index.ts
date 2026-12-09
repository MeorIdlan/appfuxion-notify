/**
 * The scaling benchmark (FR-33): measure this machine's ingest and delivery capacity with the real
 * components, and print the numbers a bottleneck analysis can be made of.
 *
 * Two modes, both against the real Postgres, Redis and RabbitMQ:
 *
 *   benchmark ingest   --rows 100000
 *   benchmark delivery --rows 50000 --provider-latency 100
 *
 * What each mode measures, and what it deliberately does not:
 *
 * - **ingest** drives the real `CreateCampaign` use case - the parser, the rule engine, the batched
 *   writes, the outbox and the credit reservation - with a synthetic CSV stream. The endpoint's
 *   multipart parsing (busboy) is not part of the number: it does not buffer the file, so it adds a
 *   constant, not a rate.
 * - **delivery** seeds jobs directly (so ingest is not in the measurement), answers the provider
 *   from a local stub with a fixed latency, and runs the real feeder, worker, broker topology,
 *   rate limiter and rule engine. The quota is raised for the run because the provider quota is
 *   *not* what this measures: it is arithmetic (`docs/scaling.md` §1). What it measures is how fast
 *   the platform can claim, call, and persist.
 *
 * Every number in `docs/scaling-benchmark.md` came out of this script's output.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import { Logger } from '@nestjs/common';
import { Client } from 'pg';

import { CreateCampaign } from '../../apps/api/src/campaigns/application/create-campaign.js';
import { PrismaCampaignRepository } from '../../apps/api/src/campaigns/infrastructure/prisma-campaign.repository.js';
import { CsvRecipientParser } from '../../apps/api/src/campaigns/infrastructure/csv-recipient-parser.js';
import { PrismaService } from '../../apps/api/src/database/prisma.service.js';
import { DeliveryFeeder } from '../../apps/api/src/delivery/application/delivery-feeder.js';
import { DeliveryWorker } from '../../apps/api/src/delivery/application/delivery-worker.js';
import { ChannelCircuitBreaker } from '../../apps/api/src/delivery/application/circuit-breaker.js';
import type { QueuedDelivery } from '../../apps/api/src/delivery/application/ports.js';
import {
  deliveryConfig,
  type DeliveryConfig,
} from '../../apps/api/src/delivery/delivery.config.js';
import { HttpProviderClient } from '../../apps/api/src/delivery/infrastructure/http-provider.client.js';
import { PrismaDeliveryStore } from '../../apps/api/src/delivery/infrastructure/prisma-delivery.store.js';
import { RabbitDeliveryConsumer } from '../../apps/api/src/delivery/infrastructure/rabbit/rabbit-delivery.consumer.js';
import { RabbitDeliveryQueue } from '../../apps/api/src/delivery/infrastructure/rabbit/rabbit-delivery.queue.js';
import { RedisRateLimiter } from '../../apps/api/src/delivery/infrastructure/redis/redis-rate-limiter.js';
import { CreditCheckRule } from '../../apps/api/src/rules/domain/credit-check.rule.js';
import { DedupRule } from '../../apps/api/src/rules/domain/dedup.rule.js';
import { QuietHoursRule } from '../../apps/api/src/rules/domain/quiet-hours.rule.js';
import { RuleEngine } from '../../apps/api/src/rules/domain/rule.js';
import { SuppressionRule } from '../../apps/api/src/rules/domain/suppression.rule.js';
import { PrismaQuotaStore } from '../../apps/api/src/rules/infrastructure/prisma-quota.store.js';
import { PrismaSuppressionStore } from '../../apps/api/src/rules/infrastructure/prisma-suppression.store.js';
import { RedisDedupStore } from '../../apps/api/src/rules/infrastructure/redis-dedup.store.js';
import { rulesConfig } from '../../apps/api/src/rules/rules.config.js';
import { shardFor } from '../../apps/api/src/shared/domain/shard.js';
import { TenantId } from '../../apps/api/src/shared/domain/tenant-id.js';
import { PrismaTenantDirectory } from '../../apps/api/src/shared/infrastructure/prisma-tenant.directory.js';

const BENCHMARK_SLUG = 'benchmark-host';
const BATCH_ROWS = 5_000;

type Mode = 'ingest' | 'delivery';

interface Options {
  mode: Mode;
  rows: number;
  channel: 'EMAIL' | 'SMS' | 'PUSH';
  providerLatencyMs: number;
  feedBatch: number;
  prefetch: number;
  timeoutMs: number;
  cleanup: boolean;
  out: string;
}

interface Sample {
  atMs: number;
  delivered: number;
  published: number;
  backlog: number;
}

interface Report {
  mode: Mode;
  rows: number;
  rowsPerSecond: number;
  messagesPerSecond: number;
  durationMs: number;
  p50LatencyMs: number | null;
  p95LatencyMs: number | null;
  peakBacklog: number;
  settings: Record<string, string | number | Record<string, number>>;
  samples: Sample[];
}

function parseOptions(argv: string[]): Options {
  const mode = (argv[0] ?? '') as Mode;

  if (mode !== 'ingest' && mode !== 'delivery') {
    throw new Error('usage: benchmark <ingest|delivery> [--rows N] [--provider-latency MS]');
  }

  const flags = new Map<string, string>();

  for (let index = 1; index < argv.length; index += 2) {
    const flag = argv[index] ?? '';
    const value = argv[index + 1] ?? '';

    if (!flag.startsWith('--')) {
      throw new Error(`unexpected argument ${flag}`);
    }

    flags.set(flag.slice(2), value);
  }

  const number = (name: string, fallback: number): number => {
    const raw = flags.get(name);

    if (raw === undefined) {
      return fallback;
    }

    const parsed = Number(raw);

    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new Error(`--${name} must be a positive integer, got ${raw}`);
    }

    return parsed;
  };

  const channel = (flags.get('channel') ?? 'EMAIL').toUpperCase();

  if (channel !== 'EMAIL' && channel !== 'SMS' && channel !== 'PUSH') {
    throw new Error('--channel must be EMAIL, SMS or PUSH');
  }

  return {
    mode,
    rows: number('rows', mode === 'ingest' ? 100_000 : 50_000),
    channel,
    providerLatencyMs: number('provider-latency', 100),
    feedBatch: number('feed-batch', 500),
    prefetch: number('prefetch', 32),
    timeoutMs: number('timeout-ms', 900_000),
    cleanup: flags.get('cleanup') === 'true',
    out: flags.get('out') ?? `.scratchpad/benchmark-${mode}-${Date.now()}.json`,
  };
}

function prismaClient(): PrismaService {
  return new PrismaService();
}

/**
 * One tenant per run, with enough quota and credit for it: the ingest path refuses a campaign the
 * tenant cannot pay for, and the point of the run is the write path, not the credit check.
 */
async function ensureTenant(prisma: PrismaService, rows: number): Promise<string> {
  const tenant = await prisma.tenant.upsert({
    where: { slug: BENCHMARK_SLUG },
    update: {
      monthlyMessageLimit: rows * 2 + 1_000_000,
      remainingCredits: rows * 2 + 1_000_000,
    },
    create: {
      slug: BENCHMARK_SLUG,
      name: 'Benchmark host',
      timezone: 'UTC',
      monthlyMessageLimit: rows * 2 + 1_000_000,
      remainingCredits: rows * 2 + 1_000_000,
    },
  });

  // Delivered work is terminal, so a previous run's campaigns do not affect this one: they are
  // SENT, not in flight, and the door only counts work still owed. Deleting them would cost a
  // cascade over every recipient and job (minutes at 200k rows) and would be measured as part of
  // the run if it happened inside it. Cleanup is explicit, and deliberately after the numbers.
  return tenant.id;
}

async function runIngest(options: Options): Promise<Report> {
  const prisma = prismaClient();
  const tenantId = await ensureTenant(prisma, options.rows);
  const config = deliveryConfig(process.env);
  const engine = new RuleEngine([
    new SuppressionRule(new PrismaSuppressionStore(prisma)),
    new QuietHoursRule(),
    new DedupRule(
      new RedisDedupStore(rulesConfig(process.env)),
      rulesConfig(process.env).dedupWindowMs,
    ),
  ]);
  const useCase = new CreateCampaign(
    new PrismaCampaignRepository(prisma),
    new CsvRecipientParser(),
    new PrismaTenantDirectory(prisma),
    new PrismaQuotaStore(prisma),
    new RuleEngine([new CreditCheckRule()]),
    engine,
    config,
  );

  const started = performance.now();
  progress(`ingesting ${String(options.rows)} rows`);
  const snapshot = await useCase.execute({
    tenantId: TenantId.create(tenantId),
    metadata: {
      name: `benchmark ingest ${new Date().toISOString()}`,
      channel: options.channel,
      template: 'Hello {{recipientId}}',
    },
    csv: csvStream(options.rows),
    correlationId: `benchmark-${randomUUID()}`,
  });
  const durationMs = performance.now() - started;

  const jobs = await prisma.notificationJob.count({ where: { campaignId: snapshot.id } });

  if (options.cleanup) {
    await prisma.campaign.delete({ where: { id: snapshot.id } });
  }

  await prisma.$disconnect();

  return {
    mode: 'ingest',
    rows: options.rows,
    rowsPerSecond: round(options.rows / (durationMs / 1_000)),
    messagesPerSecond: round(jobs / (durationMs / 1_000)),
    durationMs: round(durationMs),
    p50LatencyMs: null,
    p95LatencyMs: null,
    peakBacklog: 0,
    settings: {
      channel: options.channel,
      jobsWritten: jobs,
      batchRows: BATCH_ROWS,
    },
    samples: [],
  };
}

async function runDelivery(options: Options): Promise<Report> {
  const prisma = prismaClient();
  const tenantId = await ensureTenant(prisma, options.rows);
  const base = deliveryConfig(process.env);
  const provider = await startProviderStub(options.providerLatencyMs);

  // The quota is raised because it is not what this measures: the pipeline is. The broker ceiling
  // and the water marks stay at their deployed values: the high-water mark is what keeps the backlog
  // below a lease's worth of work, and a benchmark that raised it would measure lease expiry and
  // duplicate publishing instead of delivery.
  const config: DeliveryConfig = {
    ...base,
    enabled: false,
    feedBatchSize: options.feedBatch,
    prefetch: options.prefetch,
    rateLimitPerMinute: 100_000_000,
    providerBaseUrl: provider.url,
    providerTimeoutMs: 30_000,
  };

  const seeded = await seedJobs(prisma, tenantId, options);
  progress(`seeded ${String(options.rows)} jobs for campaign ${seeded.campaignId}`);
  const store = new PrismaDeliveryStore(prisma, config);
  const queue = new RabbitDeliveryQueue(config);
  const consumer = new RabbitDeliveryConsumer(config);
  const limiter = new RedisRateLimiter(config);
  const rules = new RuleEngine([
    new SuppressionRule(new PrismaSuppressionStore(prisma)),
    new QuietHoursRule(),
    new DedupRule(
      new RedisDedupStore(rulesConfig(process.env)),
      rulesConfig(process.env).dedupWindowMs,
    ),
  ]);
  const worker = new DeliveryWorker(
    store,
    consumer,
    new HttpProviderClient(config),
    queue,
    limiter,
    new ChannelCircuitBreaker({ failureThreshold: 100, openMs: 1_000 }),
    rules,
  );
  const feeder = new DeliveryFeeder(store, queue, config);

  const latencies: number[] = [];
  let published = 0;

  // The worker's own handler is wrapped so the report can state claim-to-persist latency, which is
  // the number an operator feels. `worker.start()` would hide it behind the same call.
  void consumer.consume(async (job: QueuedDelivery) => {
    const started = performance.now();

    await worker.handle(job);
    latencies.push(performance.now() - started);
  });

  progress('consumer connected, feeder starting');

  const samples: Sample[] = [];
  const startedAt = performance.now();
  let delivered = 0;

  try {
    while (performance.now() - startedAt < options.timeoutMs) {
      published += await feeder.tick();
      delivered = await prisma.notificationJob.count({
        where: { campaignId: seeded.campaignId, status: 'SENT' },
      });

      let backlog = 0;
      for (const channel of ['EMAIL', 'SMS', 'PUSH'] as const) {
        backlog += await queue.backlog(channel);
      }

      samples.push({
        atMs: round(performance.now() - startedAt),
        delivered,
        published,
        backlog,
      });

      if (samples.length % 20 === 0) {
        progress(
          `delivered ${String(delivered)}/${String(options.rows)}, backlog ${String(backlog)}`,
        );
      }

      if (delivered >= options.rows) {
        break;
      }

      await sleep(500);
    }
  } finally {
    await consumer.close();
    await queue.close();
    await limiter.close();
    provider.server.closeAllConnections();
    provider.server.close();
  }

  const durationMs = performance.now() - startedAt;
  const steady = samples.slice(Math.floor(samples.length * 0.2));
  const steadyMs =
    steady.length > 1 ? (steady.at(-1)?.atMs ?? 0) - (steady[0]?.atMs ?? 0) : durationMs;
  const steadyDelivered =
    steady.length > 1 ? (steady.at(-1)?.delivered ?? 0) - (steady[0]?.delivered ?? 0) : delivered;

  // The status mix is what explains a run that finished under its row count: dedup discsards,
  // skips, or deferred work - each a real outcome, none of them a lost message.
  const grouped = await prisma.notificationJob.groupBy({
    by: ['status'],
    where: { campaignId: seeded.campaignId },
    _count: { _all: true },
  });
  const statusSummary = Object.fromEntries(
    grouped.map((group) => [group.status, group._count._all]),
  ) as Record<string, number>;

  if (options.cleanup) {
    await prisma.campaign.delete({ where: { id: seeded.campaignId } });
  }

  await prisma.$disconnect();

  const sorted = [...latencies].sort((left, right) => left - right);
  const statuses = statusSummary;

  return {
    mode: 'delivery',
    rows: options.rows,
    rowsPerSecond: 0,
    messagesPerSecond: round(steadyDelivered / (steadyMs / 1_000)),
    durationMs: round(durationMs),
    p50LatencyMs: round(percentile(sorted, 0.5)),
    p95LatencyMs: round(percentile(sorted, 0.95)),
    peakBacklog: samples.reduce((peak, sample) => Math.max(peak, sample.backlog), 0),
    settings: {
      channel: options.channel,
      providerLatencyMs: options.providerLatencyMs,
      providerAccountsEquivalentPerMinute: 100_000_000,
      feedBatch: config.feedBatchSize,
      prefetch: config.prefetch,
      queueMax: config.queueMax,
      highWater: config.queueHighWater,
      lowWater: config.queueLowWater,
      delivered,
      published,
      statuses,
    },
    samples,
  };
}

/**
 * Seeds recipients and jobs with multi-row `INSERT ... SELECT unnest(...)`: one statement per batch
 * of 5,000, which is how fast a benchmark may reasonably write without measuring the ORM.
 */
async function seedJobs(
  prisma: PrismaService,
  tenantId: string,
  options: Options,
): Promise<{ campaignId: string }> {
  const campaignId = randomUUID();

  await prisma.campaign.create({
    data: {
      id: campaignId,
      tenantId,
      name: `benchmark delivery ${new Date().toISOString()}`,
      channel: options.channel,
      template: 'Hello {{recipientId}}',
      status: 'RUNNING',
      totalRecipients: options.rows,
    },
  });

  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();

  // Recipient ids and addresses are unique per run. Reusing them would be correct behaviour and
  // wrong measurement: the dedup rule would (rightly) discard the second run's messages as
  // duplicates of the first, and the report would read as a delivery failure.
  const runId = randomUUID().slice(0, 8);

  try {
    const shard = shardFor(campaignId);

    for (let start = 0; start < options.rows; start += BATCH_ROWS) {
      const count = Math.min(BATCH_ROWS, options.rows - start);
      const recipientIds = Array.from(
        { length: count },
        (_, index) => `bench-${runId}-${start + index}`,
      );
      const recipientKeys = recipientIds.map(() => randomUUID());
      const jobIds = recipientIds.map(() => randomUUID());
      const idempotencyKeys = recipientIds.map((id) => `bench:${campaignId}:${id}`);
      const emails = recipientIds.map((id) => `${id}@example.com`);
      const scheduledAt = new Date(Date.now() - 60_000).toISOString();

      await client.query(
        `INSERT INTO recipients (id, "tenantId", "campaignId", "recipientId", email, timezone)
         SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::text[], $5::text[], $6::text[])`,
        [
          recipientKeys,
          recipientIds.map(() => tenantId),
          recipientIds.map(() => campaignId),
          recipientIds,
          emails,
          recipientIds.map(() => 'UTC'),
        ],
      );

      await client.query(
        `INSERT INTO notification_jobs
           (id, "tenantId", "campaignId", "recipientId", channel, status, shard, "retryCount",
            "scheduledAt", "idempotencyKey", "updatedAt")
         SELECT * FROM unnest(
           $1::uuid[], $2::uuid[], $3::uuid[], $4::uuid[], $5::"Channel"[], $6::"NotificationStatus"[],
           $7::smallint[], $8::int[], $9::timestamptz[], $10::text[], $11::timestamptz[]
         )`,
        [
          jobIds,
          recipientIds.map(() => tenantId),
          recipientIds.map(() => campaignId),
          recipientKeys,
          recipientIds.map(() => options.channel),
          recipientIds.map(() => 'PENDING'),
          recipientIds.map(() => shard),
          recipientIds.map(() => 0),
          recipientIds.map(() => scheduledAt),
          idempotencyKeys,
          recipientIds.map(() => scheduledAt),
        ],
      );
    }
  } finally {
    await client.end();
  }

  return { campaignId };
}

/**
 * The provider, answered locally with a fixed latency. It is a stub on purpose: measuring the
 * platform's delivery capacity must not also measure the simulated provider's own database writes,
 * and the real provider's 50-200 ms latency is quoted as a setting, not hidden in the result.
 */
async function startProviderStub(latencyMs: number): Promise<{ url: string; server: Server }> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];

    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      setTimeout(() => {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            messageId: `stub-${randomUUID()}`,
            provider: 'benchmark-stub',
            status: 'ACCEPTED',
          }),
        );
      }, latencyMs);
    });
  });

  await new Promise<void>((resolveListen) => {
    server.listen(0, '127.0.0.1', () => resolveListen());
  });

  const address = server.address();

  if (address === null || typeof address === 'string') {
    throw new Error('could not bind the provider stub');
  }

  return { url: `http://127.0.0.1:${address.port}`, server };
}

/** A synthetic upload: the same header and column order the endpoint accepts, read lazily. */
function csvStream(rows: number): AsyncIterable<string> {
  const chunks = function* generate(): Generator<string> {
    yield 'recipientId,email,phone,timezone\n';

    const chunk: string[] = [];

    for (let index = 0; index < rows; index += 1) {
      chunk.push(`bench-${index},bench-${index}@example.com,,UTC\n`);

      if (chunk.length === 1_000) {
        yield chunk.join('');
        chunk.length = 0;
      }
    }

    if (chunk.length > 0) {
      yield chunk.join('');
    }
  };

  const iterator = chunks();

  return {
    [Symbol.asyncIterator]: (): AsyncIterator<string> => ({
      next: () => Promise.resolve(iterator.next()),
    }),
  };
}

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) {
    return 0;
  }

  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1);

  return sorted[index] ?? 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => {
    setTimeout(resolveSleep, ms);
  });
}

/** Progress goes to stderr so a long run is diagnosable while it is still running. */
function progress(message: string): void {
  process.stderr.write(`[benchmark] ${message}\n`);
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
function format(report: Report): string {
  const lines = [
    '',
    `benchmark ${report.mode}: ${report.rows.toLocaleString('en-US')} rows in ${(report.durationMs / 1_000).toFixed(1)} s`,
    report.mode === 'ingest'
      ? `  ingest rate      ${report.rowsPerSecond.toLocaleString('en-US')} rows/s (${report.messagesPerSecond} jobs/s)`
      : `  delivery rate    ${report.messagesPerSecond.toLocaleString('en-US')} msg/s (steady window)`,
    report.mode === 'delivery'
      ? `  claim->persist   p50 ${report.p50LatencyMs} ms, p95 ${report.p95LatencyMs} ms`
      : null,
    report.mode === 'delivery'
      ? `  peak backlog     ${report.peakBacklog.toLocaleString('en-US')} messages`
      : null,
    report.mode === 'delivery'
      ? `  outcome          ${Object.entries(
          (report.settings.statuses as Record<string, number>) ?? {},
        )
          .map(([status, count]) => `${status} ${count.toLocaleString('en-US')}`)
          .join(', ')}`
      : null,
    `  settings         ${Object.entries(report.settings)
      .filter((entry): entry is [string, string | number] => typeof entry[1] !== 'object')
      .map(([key, value]) => `${key}=${String(value)}`)
      .join(' ')}`,
    '',
  ];

  return lines.filter((line) => line !== null).join('\n');
}

async function main(): Promise<void> {
  // The worker logs one structured event per message; at benchmark volume that is the loudest thing
  // in the process and it is not the thing being measured.
  Logger.overrideLogger([]);

  const options = parseOptions(process.argv.slice(2));
  const report = options.mode === 'ingest' ? await runIngest(options) : await runDelivery(options);

  const outPath = resolve(options.out);
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(report, null, 2));

  process.stdout.write(format(report));
  process.stdout.write(`raw samples: ${outPath}\n`);

  // Sockets held by undici's keep-alive pool and by ioredis would keep the process alive after the
  // measurement is over; the numbers are written, so leaving is the correct next step.
  process.exit(0);
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
  process.exit(1);
});
