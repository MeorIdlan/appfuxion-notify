import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { Campaign } from '../src/campaigns/domain/campaign.js';
import { RecipientRow } from '../src/campaigns/domain/recipient-row.js';
import { PrismaCampaignRepository } from '../src/campaigns/infrastructure/prisma-campaign.repository.js';
import { PrismaService } from '../src/database/prisma.service.js';
import type { DeliveryConfig } from '../src/delivery/delivery.config.js';
import { PrismaDeliveryStore } from '../src/delivery/infrastructure/prisma-delivery.store.js';
import { SHARD_COUNT, shardFor } from '../src/shared/domain/shard.js';
import { TenantId } from '../src/shared/domain/tenant-id.js';

const prisma = new PrismaService();

function config(overrides: Partial<DeliveryConfig> = {}): DeliveryConfig {
  return {
    enabled: false,
    rabbitUrl: 'amqp://unused',
    providerBaseUrl: 'http://unused',
    providerTimeoutMs: 1_000,
    feedBatchSize: 100,
    feedIntervalMs: 1_000,
    feedInstances: 1,
    feedInstance: 0,
    leaseMs: 60_000,
    processingTimeoutMs: 300_000,
    prefetch: 1,
    queueMax: 20_000,
    queueHighWater: 5_000,
    queueLowWater: 1_000,
    queueBacklogSafety: 0.8,
    maxBacklogMinutes: 20_160,
    redisUrl: 'redis://unused',
    rateLimitPerMinute: 100,
    rateLimitBurst: 5,
    rateLimitWindowMs: 60_000,
    accountsPerChannel: 1,
    rateLimitMaxWaitMs: 30_000,
    breakerThreshold: 5,
    breakerOpenMs: 30_000,
    outboxBatchSize: 100,
    outboxIntervalMs: 1_000,
    ...overrides,
  };
}

async function truncate(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE outbox_events, delivery_attempts, notification_jobs, recipients, campaigns, tenants CASCADE',
  );
}

async function seedTenant(): Promise<string> {
  const tenant = await prisma.tenant.create({
    data: { slug: `tenant-${randomUUID()}`, name: 'Acme Inc' },
  });

  return tenant.id;
}

/**
 * A campaign id whose shard satisfies `predicate`, so a two-instance split can be seeded without
 * guessing which uuid lands where.
 */
function campaignIdWhere(predicate: (shard: number) => boolean): string {
  for (let attempt = 0; attempt < 10_000; attempt += 1) {
    const id = randomUUID();

    if (predicate(shardFor(id))) {
      return id;
    }
  }

  throw new Error('could not find a campaign id for the requested shard');
}

async function seedCampaignJob(tenantId: string, campaignId: string): Promise<string> {
  const campaign = await prisma.campaign.create({
    data: {
      id: campaignId,
      tenantId,
      name: 'Winter sale',
      channel: 'EMAIL',
      template: 'Hello {{recipientId}}',
      status: 'RUNNING',
      ingestedAt: new Date(),
    },
  });
  const recipient = await prisma.recipient.create({
    data: {
      tenantId,
      campaignId: campaign.id,
      recipientId: `r-${randomUUID()}`,
      email: 'someone@example.com',
    },
  });
  const job = await prisma.notificationJob.create({
    data: {
      tenantId,
      campaignId: campaign.id,
      recipientId: recipient.id,
      channel: 'EMAIL',
      shard: shardFor(campaign.id),
      scheduledAt: new Date(Date.now() - 1_000),
      idempotencyKey: `key-${randomUUID()}`,
    },
  });

  return job.id;
}

beforeAll(async () => {
  await prisma.$connect();
});

beforeEach(async () => {
  await truncate();
});

afterAll(async () => {
  await truncate();
  await prisma.$disconnect();
});

describe('ingest', () => {
  it('writes one shard for every job of a campaign, derived from the campaign id', async () => {
    const tenantId = await seedTenant();
    const repository = new PrismaCampaignRepository(prisma);
    const campaign = Campaign.create({
      tenantId: TenantId.create(tenantId),
      name: 'Winter sale',
      channel: 'EMAIL',
      template: 'Hello {{recipientId}}',
    });

    await repository.create(campaign);
    await repository.appendBatch(
      campaign,
      ['r1', 'r2', 'r3'].map((id) =>
        RecipientRow.create({ recipientId: id, email: `${id}@example.com`, phone: null }, 'EMAIL'),
      ),
    );

    const jobs = await prisma.notificationJob.findMany({
      where: { campaignId: campaign.id },
      select: { shard: true },
    });

    expect(jobs).toHaveLength(3);
    expect(new Set(jobs.map((job) => job.shard))).toEqual(new Set([shardFor(campaign.id)]));
  });
});

describe('migration backfill', () => {
  it('computes the same shard as the application function', async () => {
    const ids = Array.from({ length: 12 }, () => randomUUID());
    const rows = await prisma.$queryRawUnsafe<{ id: string; shard: number }[]>(
      `SELECT id, (('x' || substr(md5(lower(id::text)), 1, 7))::bit(28)::int % ${SHARD_COUNT})::smallint AS shard
       FROM unnest($1::uuid[]) AS id`,
      ids,
    );

    for (const row of rows) {
      expect(row.shard).toBe(shardFor(row.id));
    }
  });
});

describe('partitioned lease', () => {
  it('gives each instance only its own shards', async () => {
    const tenantId = await seedTenant();
    const firstShard = campaignIdWhere((shard) => shard % 2 === 0);
    const secondShard = campaignIdWhere((shard) => shard % 2 === 1);
    const firstJob = await seedCampaignJob(tenantId, firstShard);
    const secondJob = await seedCampaignJob(tenantId, secondShard);

    const instanceZero = new PrismaDeliveryStore(
      prisma,
      config({ feedInstances: 2, feedInstance: 0 }),
    );
    const instanceOne = new PrismaDeliveryStore(
      prisma,
      config({ feedInstances: 2, feedInstance: 1 }),
    );

    const zero = await instanceZero.leaseDueJobs(10, new Date());
    const one = await instanceOne.leaseDueJobs(10, new Date());

    expect(zero.map((job) => job.jobId)).toEqual([firstJob]);
    expect(one.map((job) => job.jobId)).toEqual([secondJob]);
  });

  it('leases every due row when one instance serves the whole table', async () => {
    const tenantId = await seedTenant();
    const even = await seedCampaignJob(
      tenantId,
      campaignIdWhere((shard) => shard % 2 === 0),
    );
    const odd = await seedCampaignJob(
      tenantId,
      campaignIdWhere((shard) => shard % 2 === 1),
    );

    const store = new PrismaDeliveryStore(prisma, config());

    const leased = await store.leaseDueJobs(10, new Date());

    expect(new Set(leased.map((job) => job.jobId))).toEqual(new Set([even, odd]));
  });

  it('indexes the shard, the status and the due time, and dropped the global indexes', async () => {
    const rows = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`
      SELECT indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename = 'notification_jobs'
    `;

    const shardIndex = rows.find(
      (row) => row.indexname === 'notification_jobs_shard_status_scheduledAt_idx',
    );

    expect(shardIndex?.indexdef).toMatch(/\(shard, status, "scheduledAt"\)/);
    expect(rows.some((row) => row.indexname === 'notification_jobs_status_scheduledAt_idx')).toBe(
      false,
    );
    expect(
      rows.some((row) => row.indexname === 'notification_jobs_status_scheduledAt_enqueuedAt_idx'),
    ).toBe(false);
  });
});
