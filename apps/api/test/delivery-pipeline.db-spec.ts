import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';

import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import amqp, { type Channel, type ChannelModel } from 'amqplib';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { CHANNELS } from '@appfuxion/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/database/prisma.service.js';
import { DeliveryFeeder } from '../src/delivery/application/delivery-feeder.js';
import { DeliveryWorker } from '../src/delivery/application/delivery-worker.js';
import { ChannelCircuitBreaker } from '../src/delivery/application/circuit-breaker.js';
import type { DeliveryConfig } from '../src/delivery/delivery.config.js';
import { HttpProviderClient } from '../src/delivery/infrastructure/http-provider.client.js';
import { PrismaDeliveryStore } from '../src/delivery/infrastructure/prisma-delivery.store.js';
import { RabbitDeliveryConsumer } from '../src/delivery/infrastructure/rabbit/rabbit-delivery.consumer.js';
import { RabbitDeliveryQueue } from '../src/delivery/infrastructure/rabbit/rabbit-delivery.queue.js';
import { RedisRateLimiter } from '../src/delivery/infrastructure/redis/redis-rate-limiter.js';
import { RuleEngine } from '../src/rules/domain/rule.js';
import type { NotificationRuleContext } from '../src/rules/domain/contexts.js';
import {
  DELIVERY_DEAD_LETTER_QUEUE,
  assertDeliveryTopology,
  deliveryQueueName,
} from '../src/delivery/infrastructure/rabbit/rabbit-topology.js';
import { PROVIDER_CONFIG, type ProviderConfig } from '../src/provider/provider.config.js';

const prisma = new PrismaService();

const providerSettings: ProviderConfig = {
  latencyMinMs: 0,
  latencyMaxMs: 0,
  failureRate: 0,
  rateLimitPerMinute: 10_000,
};

let app: INestApplication<App>;
let config: DeliveryConfig;
let store: PrismaDeliveryStore;
let queue: RabbitDeliveryQueue;
let consumer: RabbitDeliveryConsumer;
let worker: DeliveryWorker;
let feeder: DeliveryFeeder;
let limiter: RedisRateLimiter;
let consuming: Promise<void>;
let broker: ChannelModel;
let brokerChannel: Channel;

function deliveryConfigFor(providerBaseUrl: string): DeliveryConfig {
  return {
    enabled: false,
    rabbitUrl: process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672',
    providerBaseUrl,
    providerTimeoutMs: 5_000,
    feedBatchSize: 50,
    feedIntervalMs: 1_000,
    feedInstances: 1,
    feedInstance: 0,
    leaseMs: 60_000,
    processingTimeoutMs: 300_000,
    prefetch: 4,
    queueMax: 20_000,
    queueHighWater: 5_000,
    queueLowWater: 1_000,
    queueBacklogSafety: 0.8,
    maxBacklogMinutes: 20_160,
    redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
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
}

async function seedCampaign(recipients: number): Promise<{
  tenantId: string;
  campaignId: string;
}> {
  const tenant = await prisma.tenant.create({
    data: { slug: `tenant-${randomUUID()}`, name: 'Acme Inc', timezone: 'Asia/Kuala_Lumpur' },
  });
  const campaign = await prisma.campaign.create({
    data: {
      tenantId: tenant.id,
      name: 'Winter sale',
      channel: 'EMAIL',
      template: 'Hello {{recipientId}}',
      status: 'SCHEDULED',
      totalRecipients: recipients,
      ingestedAt: new Date(),
    },
  });

  for (let index = 0; index < recipients; index += 1) {
    const recipient = await prisma.recipient.create({
      data: {
        tenantId: tenant.id,
        campaignId: campaign.id,
        recipientId: `r-${index}`,
        email: `r-${index}@example.com`,
      },
    });

    await prisma.notificationJob.create({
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
  }

  return { tenantId: tenant.id, campaignId: campaign.id };
}

async function truncate(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE provider_messages, outbox_events, delivery_attempts, notification_jobs, recipients, campaigns, tenants CASCADE',
  );
}

async function purgeBroker(): Promise<void> {
  // Idempotent, and it guarantees the queues exist before a purge asks for them: the
  // consumer declares them asynchronously, and purging an unknown queue closes the channel.
  await assertDeliveryTopology(brokerChannel, config.queueMax);

  for (const channel of CHANNELS) {
    await brokerChannel.purgeQueue(deliveryQueueName(channel));
  }

  await brokerChannel.purgeQueue(DELIVERY_DEAD_LETTER_QUEUE);
}

/** Drives the feeder (which also closes finished campaigns) until the campaign settles. */
async function waitForCampaign(campaignId: string, timeoutMs = 20_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await feeder.tick();

    const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });

    if (campaign?.status === 'COMPLETED' || campaign?.status === 'FAILED') {
      return campaign.status;
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(`campaign ${campaignId} did not settle within ${timeoutMs} ms`);
}

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PROVIDER_CONFIG)
    .useValue(providerSettings)
    .compile();

  app = moduleRef.createNestApplication();
  await app.listen(0, '127.0.0.1');

  const address = (app.getHttpServer() as Server).address();

  if (address === null || typeof address === 'string') {
    throw new Error('the test server did not bind a port');
  }

  config = deliveryConfigFor(`http://127.0.0.1:${address.port}`);

  await prisma.$connect();

  store = new PrismaDeliveryStore(prisma, config);
  queue = new RabbitDeliveryQueue(config);
  consumer = new RabbitDeliveryConsumer(config);
  feeder = new DeliveryFeeder(store, queue, config);
  limiter = new RedisRateLimiter(config);
  worker = new DeliveryWorker(
    store,
    consumer,
    new HttpProviderClient(config),
    queue,
    limiter,
    new ChannelCircuitBreaker({ failureThreshold: 5, openMs: 30_000 }),
    new RuleEngine<NotificationRuleContext>([]),
  );

  broker = await amqp.connect(config.rabbitUrl);
  brokerChannel = await broker.createChannel();
  await assertDeliveryTopology(brokerChannel, config.queueMax);

  consuming = consumer.consume((job) => worker.handle(job));
});

beforeEach(async () => {
  await truncate();
  await purgeBroker();
});

afterAll(async () => {
  await consumer.close();
  await consuming;
  await queue.close();
  await limiter.close();
  await brokerChannel.close();
  await broker.close();
  await truncate();
  await prisma.$disconnect();
  await app.close();
});

describe('delivery pipeline', () => {
  it('delivers a campaign end to end through the broker and the provider', async () => {
    const seeded = await seedCampaign(3);

    await feeder.tick();
    await expect(waitForCampaign(seeded.campaignId)).resolves.toBe('COMPLETED');

    const campaign = await prisma.campaign.findUniqueOrThrow({
      where: { id: seeded.campaignId },
    });
    expect(campaign).toMatchObject({ status: 'COMPLETED', sentCount: 3, failedCount: 0 });

    const jobs = await prisma.notificationJob.findMany({
      where: { campaignId: seeded.campaignId },
    });
    expect(jobs.map((job) => job.status)).toEqual(['SENT', 'SENT', 'SENT']);

    const attempts = await prisma.deliveryAttempt.findMany({
      where: { job: { campaignId: seeded.campaignId } },
    });
    expect(attempts).toHaveLength(3);
    expect(attempts.every((attempt) => attempt.status === 'SUCCESS')).toBe(true);

    const messages = await prisma.providerMessage.findMany({
      where: { campaignId: seeded.campaignId },
    });
    expect(messages).toHaveLength(3);
    expect(messages.map((message) => message.recipient).sort()).toEqual([
      'r-0@example.com',
      'r-1@example.com',
      'r-2@example.com',
    ]);
    expect(messages.every((message) => message.status === 'ACCEPTED')).toBe(true);
    expect(messages.map((message) => message.body).sort()).toEqual([
      'Hello r-0',
      'Hello r-1',
      'Hello r-2',
    ]);

    const events = await prisma.outboxEvent.findMany({
      where: { tenantId: seeded.tenantId, type: 'NotificationSent' },
    });
    expect(events).toHaveLength(3);

    const detail = await request(app.getHttpServer())
      .get(`/campaigns/${seeded.campaignId}`)
      .set('x-tenant-id', seeded.tenantId)
      .expect(200);

    const details = detail.body as {
      campaign: { sentCount: number; status: string };
      metrics: {
        throughputPerMinute: number;
        deliveryRate: number;
        statusCounts: { SENT: number };
      };
    };
    expect(details.campaign).toMatchObject({ sentCount: 3, status: 'COMPLETED' });
    expect(details.metrics.statusCounts.SENT).toBe(3);
    expect(details.metrics.throughputPerMinute).toBe(3);
    expect(details.metrics.deliveryRate).toBe(1);
  });

  it('delivers a message once when the same job is handed to the worker twice', async () => {
    const seeded = await seedCampaign(1);
    const job = await prisma.notificationJob.findFirstOrThrow({
      where: { campaignId: seeded.campaignId },
    });
    const queued = {
      jobId: job.id,
      tenantId: seeded.tenantId,
      campaignId: seeded.campaignId,
      channel: 'EMAIL' as const,
      retryCount: 0,
      correlationId: null,
    };

    await worker.handle(queued);
    await worker.handle(queued);

    await expect(prisma.deliveryAttempt.count({ where: { jobId: job.id } })).resolves.toBe(1);
    await expect(prisma.providerMessage.count({ where: { jobId: job.id } })).resolves.toBe(1);

    const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: seeded.campaignId } });
    expect(campaign.sentCount).toBe(1);
  });

  it('does not deliver the same job twice when the feeder sees it again', async () => {
    const seeded = await seedCampaign(1);

    await feeder.tick();
    await waitForCampaign(seeded.campaignId);

    // A second pass over a settled campaign must publish nothing.
    await feeder.tick();
    await new Promise((resolve) => setTimeout(resolve, 300));

    const attempts = await prisma.deliveryAttempt.findMany({
      where: { job: { campaignId: seeded.campaignId } },
    });
    const messages = await prisma.providerMessage.findMany({
      where: { campaignId: seeded.campaignId },
    });

    expect(attempts).toHaveLength(1);
    expect(messages).toHaveLength(1);
  });
});
