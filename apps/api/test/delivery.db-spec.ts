import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Channel } from '@appfuxion/shared';

import type { DeliveryConfig } from '../src/delivery/delivery.config.js';
import { PrismaDeliveryStore } from '../src/delivery/infrastructure/prisma-delivery.store.js';
import { ProviderError } from '../src/delivery/application/ports.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { TenantId } from '../src/shared/domain/tenant-id.js';

const prisma = new PrismaService();

const config: DeliveryConfig = {
  enabled: false,
  rabbitUrl: 'amqp://unused',
  providerBaseUrl: 'http://unused',
  providerTimeoutMs: 1_000,
  feedBatchSize: 10,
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
};

const store = new PrismaDeliveryStore(prisma, config);

async function truncate(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE outbox_events, delivery_attempts, notification_jobs, recipients, campaigns, tenants CASCADE',
  );
}

interface SeededJob {
  tenantId: string;
  campaignId: string;
  jobId: string;
}

async function seedJob(
  options: {
    channel?: Channel;
    scheduledAt?: Date;
    status?: 'PENDING' | 'PROCESSING';
    correlationId?: string;
  } = {},
): Promise<SeededJob> {
  const tenant = await prisma.tenant.create({
    data: { slug: `tenant-${randomUUID()}`, name: 'Acme Inc' },
  });

  const campaign = await prisma.campaign.create({
    data: {
      tenantId: tenant.id,
      name: 'Winter sale',
      channel: options.channel ?? 'EMAIL',
      template: 'Hello {{recipientId}}',
      status: 'RUNNING',
      ingestedAt: new Date(),
    },
  });

  const recipient = await prisma.recipient.create({
    data: {
      tenantId: tenant.id,
      campaignId: campaign.id,
      recipientId: `r-${randomUUID()}`,
      email: 'someone@example.com',
    },
  });

  const job = await prisma.notificationJob.create({
    data: {
      tenantId: tenant.id,
      campaignId: campaign.id,
      recipientId: recipient.id,
      channel: options.channel ?? 'EMAIL',
      shard: 0,
      status: options.status ?? 'PENDING',
      scheduledAt: options.scheduledAt ?? new Date(Date.now() - 1_000),
      correlationId: options.correlationId ?? null,
      idempotencyKey: `key-${randomUUID()}`,
    },
  });

  return { tenantId: tenant.id, campaignId: campaign.id, jobId: job.id };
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

describe('PrismaDeliveryStore.leaseDueJobs', () => {
  it('leases due jobs, skips future ones, and does not lease the same job twice', async () => {
    const due = await seedJob();
    const future = await seedJob({ scheduledAt: new Date(Date.now() + 60_000) });
    const now = new Date();

    const first = await store.leaseDueJobs(10, now);

    expect(first.map((job) => job.jobId)).toEqual([due.jobId]);
    expect(first[0]).toMatchObject({
      tenantId: due.tenantId,
      campaignId: due.campaignId,
      channel: 'EMAIL',
      retryCount: 0,
    });
    expect(first.map((job) => job.jobId)).not.toContain(future.jobId);

    const leased = await prisma.notificationJob.findUniqueOrThrow({ where: { id: due.jobId } });
    expect(leased.enqueuedAt).not.toBeNull();

    await expect(store.leaseDueJobs(10, now)).resolves.toEqual([]);
  });

  it('leases a job again once its lease has expired', async () => {
    const due = await seedJob();
    const now = new Date();

    await store.leaseDueJobs(10, now);

    const later = new Date(now.getTime() + config.leaseMs + 1_000);
    const again = await store.leaseDueJobs(10, later);

    expect(again.map((job) => job.jobId)).toEqual([due.jobId]);
  });

  it('respects the batch limit, oldest schedule first', async () => {
    const older = await seedJob({ scheduledAt: new Date(Date.now() - 60_000) });
    const newer = await seedJob({ scheduledAt: new Date(Date.now() - 30_000) });

    const leased = await store.leaseDueJobs(1, new Date());

    expect(leased.map((job) => job.jobId)).toEqual([older.jobId]);
    expect(leased.map((job) => job.jobId)).not.toContain(newer.jobId);
  });

  it('leases only the channels the feeder is open for, so a paused channel cannot starve it', async () => {
    // The EMAIL job is the oldest due row: without the channel filter it would occupy the batch
    // forever while EMAIL is paused for back-pressure.
    const paused = await seedJob({
      channel: 'EMAIL',
      scheduledAt: new Date(Date.now() - 120_000),
    });
    const open = await seedJob({ channel: 'SMS', scheduledAt: new Date(Date.now() - 1_000) });

    const leased = await store.leaseDueJobs(10, new Date(), ['SMS']);

    expect(leased.map((job) => job.jobId)).toEqual([open.jobId]);
    expect(leased.map((job) => job.jobId)).not.toContain(paused.jobId);
  });

  it('carries the ingest correlation id from the lease to the claim', async () => {
    await seedJob({ correlationId: 'corr-upload-42' });

    const [queued] = await store.leaseDueJobs(10, new Date());
    expect(queued?.correlationId).toBe('corr-upload-42');

    if (queued === undefined) {
      throw new Error('the seeded job should have been leaseable');
    }

    const claimed = await store.claim(queued);
    expect(claimed?.correlationId).toBe('corr-upload-42');
  });

  it('hands a lease back when a publish fails', async () => {
    const due = await seedJob();
    await store.leaseDueJobs(10, new Date());

    await store.releaseLease([due.jobId]);

    const released = await prisma.notificationJob.findUniqueOrThrow({ where: { id: due.jobId } });
    expect(released.enqueuedAt).toBeNull();
  });
});

describe('PrismaDeliveryStore.recoverStalled', () => {
  it('returns a job stuck in PROCESSING to PENDING', async () => {
    const stuck = await seedJob({ status: 'PROCESSING' });
    await prisma.notificationJob.update({
      where: { id: stuck.jobId },
      data: { updatedAt: new Date(Date.now() - config.processingTimeoutMs - 60_000) },
    });

    const recovered = await store.recoverStalled(new Date(), config.processingTimeoutMs);

    expect(recovered).toBe(1);
    const row = await prisma.notificationJob.findUniqueOrThrow({ where: { id: stuck.jobId } });
    expect(row.status).toBe('PENDING');
  });

  it('leaves a job that is still being processed alone', async () => {
    const active = await seedJob({ status: 'PROCESSING' });

    const recovered = await store.recoverStalled(new Date(), config.processingTimeoutMs);

    expect(recovered).toBe(0);
    const row = await prisma.notificationJob.findUniqueOrThrow({ where: { id: active.jobId } });
    expect(row.status).toBe('PROCESSING');
  });
});

describe('PrismaDeliveryStore.claim', () => {
  it('claims a PENDING job once, with the attempt number and the campaign for rendering', async () => {
    const seeded = await seedJob();
    const queued = {
      jobId: seeded.jobId,
      tenantId: seeded.tenantId,
      campaignId: seeded.campaignId,
      channel: 'EMAIL' as const,
      retryCount: 0,
      correlationId: null,
    };

    const claimed = await store.claim(queued);

    expect(claimed).toMatchObject({
      jobId: seeded.jobId,
      attempt: 1,
      campaignName: 'Winter sale',
      template: 'Hello {{recipientId}}',
    });
    expect(claimed?.notification.currentStatus).toBe('PROCESSING');
    expect(claimed?.recipient.email).toBe('someone@example.com');

    // The second worker of a duplicate message gets nothing, which is the guarantee.
    await expect(store.claim(queued)).resolves.toBeNull();
  });

  it('refuses a job of another tenant', async () => {
    const seeded = await seedJob();

    const claimed = await store.claim({
      jobId: seeded.jobId,
      tenantId: randomUUID(),
      campaignId: seeded.campaignId,
      channel: 'EMAIL',
      retryCount: 0,
      correlationId: null,
    });

    expect(claimed).toBeNull();
  });
});

describe('PrismaDeliveryStore outcomes', () => {
  async function claimedFor(seeded: SeededJob) {
    const claimed = await store.claim({
      jobId: seeded.jobId,
      tenantId: seeded.tenantId,
      campaignId: seeded.campaignId,
      channel: 'EMAIL',
      retryCount: 0,
      correlationId: null,
    });

    if (claimed === null) {
      throw new Error('the seeded job should have been claimable');
    }

    return claimed;
  }

  it('records a send: the job, its attempt row and the NotificationSent event', async () => {
    const seeded = await seedJob();
    const claimed = await claimedFor(seeded);

    claimed.notification.markSent();
    await store.recordSent(claimed, {
      messageId: 'provider-1',
      provider: 'email',
      acceptedAt: new Date(),
      duplicate: false,
    });

    const job = await prisma.notificationJob.findUniqueOrThrow({ where: { id: seeded.jobId } });
    expect(job.status).toBe('SENT');

    const attempt = await prisma.deliveryAttempt.findFirstOrThrow({
      where: { jobId: seeded.jobId },
    });
    expect(attempt).toMatchObject({ attempt: 1, provider: 'email', status: 'SUCCESS' });

    const events = await prisma.outboxEvent.findMany({ where: { aggregateId: seeded.jobId } });
    expect(events.map((event) => event.type)).toEqual(['NotificationSent']);
  });

  it('records a failure: the retry count, the reason and the NotificationFailed event', async () => {
    const seeded = await seedJob();
    const claimed = await claimedFor(seeded);

    claimed.notification.markFailed('provider responded 503');
    await store.recordFailure(claimed, new ProviderError('provider responded 503', true, 'email'));

    const job = await prisma.notificationJob.findUniqueOrThrow({ where: { id: seeded.jobId } });
    expect(job.status).toBe('FAILED');
    expect(job.retryCount).toBe(1);

    const attempt = await prisma.deliveryAttempt.findFirstOrThrow({
      where: { jobId: seeded.jobId },
    });
    expect(attempt.status).toBe('FAILURE');
    expect(attempt.response).toMatchObject({ reason: 'provider responded 503', retryable: true });

    const events = await prisma.outboxEvent.findMany({ where: { aggregateId: seeded.jobId } });
    expect(events.map((event) => event.type)).toEqual(['NotificationFailed']);
  });

  it('rehydrates the notification with its tenant, so no write can cross tenants', async () => {
    const seeded = await seedJob();
    const claimed = await claimedFor(seeded);

    expect(claimed.notification.tenantId.value).toBe(seeded.tenantId);
    expect(TenantId.create(seeded.tenantId).equals(claimed.notification.tenantId)).toBe(true);
  });
});

describe('campaign progress', () => {
  async function seedCampaign(jobs: number): Promise<{
    tenantId: string;
    campaignId: string;
    jobIds: string[];
  }> {
    const tenant = await prisma.tenant.create({
      data: { slug: `tenant-${randomUUID()}`, name: 'Acme Inc' },
    });
    const campaign = await prisma.campaign.create({
      data: {
        tenantId: tenant.id,
        name: 'Winter sale',
        channel: 'EMAIL',
        template: 'Hello {{recipientId}}',
        status: 'SCHEDULED',
        totalRecipients: jobs,
      },
    });

    const jobIds: string[] = [];

    for (let index = 0; index < jobs; index += 1) {
      const recipient = await prisma.recipient.create({
        data: {
          tenantId: tenant.id,
          campaignId: campaign.id,
          recipientId: `r-${index}`,
          email: `r-${index}@example.com`,
        },
      });
      const job = await prisma.notificationJob.create({
        data: {
          tenantId: tenant.id,
          campaignId: campaign.id,
          recipientId: recipient.id,
          channel: 'EMAIL',
          shard: 0,
          scheduledAt: new Date(Date.now() - 1_000),
          idempotencyKey: `key-${randomUUID()}`,
        },
      });
      jobIds.push(job.id);
    }

    return { tenantId: tenant.id, campaignId: campaign.id, jobIds };
  }

  async function claimJob(seeded: { tenantId: string; campaignId: string }, jobId: string) {
    const claimed = await store.claim({
      jobId,
      tenantId: seeded.tenantId,
      campaignId: seeded.campaignId,
      channel: 'EMAIL',
      retryCount: 0,
      correlationId: null,
    });

    if (claimed === null) {
      throw new Error('the seeded job should have been claimable');
    }

    return claimed;
  }

  async function deliver(
    seeded: { tenantId: string; campaignId: string },
    jobId: string,
    outcome: 'SENT' | 'FAILED',
  ): Promise<void> {
    const claimed = await claimJob(seeded, jobId);

    if (outcome === 'SENT') {
      claimed.notification.markSent();
      await store.recordSent(claimed, {
        messageId: randomUUID(),
        provider: 'email',
        acceptedAt: new Date(),
        duplicate: false,
      });
      return;
    }

    claimed.notification.markFailed('provider responded 503');
    await store.recordFailure(claimed, new ProviderError('provider responded 503', true, 'email'));
  }

  /** The feeder's sweep is what closes a campaign; each delivery only counts itself. */
  async function sweep(): Promise<void> {
    await store.completeFinishedCampaigns();
  }

  it('marks a campaign RUNNING on the first result and COMPLETED when the last job settles', async () => {
    const seeded = await seedCampaign(2);

    await deliver(seeded, seeded.jobIds[0] as string, 'SENT');
    await sweep();

    let campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: seeded.campaignId } });
    expect(campaign).toMatchObject({ status: 'RUNNING', sentCount: 1, failedCount: 0 });

    await deliver(seeded, seeded.jobIds[1] as string, 'SENT');
    await sweep();

    campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: seeded.campaignId } });
    expect(campaign).toMatchObject({ status: 'COMPLETED', sentCount: 2, failedCount: 0 });
  });

  it('counts a partial failure and still completes the campaign', async () => {
    const seeded = await seedCampaign(2);

    await deliver(seeded, seeded.jobIds[0] as string, 'SENT');
    await deliver(seeded, seeded.jobIds[1] as string, 'FAILED');
    await sweep();

    const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: seeded.campaignId } });
    expect(campaign).toMatchObject({ status: 'COMPLETED', sentCount: 1, failedCount: 1 });
  });

  it('marks a campaign FAILED when nothing was delivered', async () => {
    const seeded = await seedCampaign(1);

    await deliver(seeded, seeded.jobIds[0] as string, 'FAILED');
    await sweep();

    const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: seeded.campaignId } });
    expect(campaign).toMatchObject({ status: 'FAILED', sentCount: 0, failedCount: 1 });
  });

  it('leaves a campaign alone while one of its jobs is still in flight', async () => {
    const seeded = await seedCampaign(2);

    await deliver(seeded, seeded.jobIds[0] as string, 'SENT');
    await sweep();

    const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: seeded.campaignId } });
    expect(campaign.status).toBe('RUNNING');
    await expect(store.completeFinishedCampaigns()).resolves.toBe(0);
  });

  it('schedules a retry without counting a failure or closing the campaign', async () => {
    const seeded = await seedCampaign(1);
    const claimed = await claimJob(seeded, seeded.jobIds[0] as string);

    claimed.notification.markFailed('provider responded 503');
    const retryAt = claimed.notification.planRetry(new Date());
    await store.recordFailure(claimed, new ProviderError('provider responded 503', true, 'email'));
    await sweep();

    const job = await prisma.notificationJob.findUniqueOrThrow({
      where: { id: seeded.jobIds[0] },
    });
    expect(job).toMatchObject({ status: 'PENDING', retryCount: 1 });
    expect(job.scheduledAt.getTime()).toBe(retryAt.getTime());

    const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: seeded.campaignId } });
    expect(campaign).toMatchObject({ status: 'RUNNING', sentCount: 0, failedCount: 0 });
  });
});
