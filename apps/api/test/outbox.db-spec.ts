import { randomUUID } from 'node:crypto';

import amqp, { type Channel, type ChannelModel } from 'amqplib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { PrismaService } from '../src/database/prisma.service.js';
import type { DeliveryConfig } from '../src/delivery/delivery.config.js';
import {
  EVENTS_AUDIT_QUEUE,
  assertDeliveryTopology,
} from '../src/delivery/infrastructure/rabbit/rabbit-topology.js';
import { OutboxRelay } from '../src/outbox/outbox-relay.js';
import { PrismaOutboxStore } from '../src/outbox/prisma-outbox.store.js';
import { RabbitEventPublisher } from '../src/outbox/rabbit-event.publisher.js';

const prisma = new PrismaService();

function config(overrides: Partial<DeliveryConfig> = {}): DeliveryConfig {
  return {
    enabled: false,
    rabbitUrl: process.env.RABBITMQ_URL ?? 'amqp://guest:guest@localhost:5672',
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
    ...overrides,
  };
}

const store = new PrismaOutboxStore(prisma);

let broker: ChannelModel;
let brokerChannel: Channel;

async function waitFor<T>(read: () => Promise<T | null>, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const value = await read();

    if (value !== null) {
      return value;
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  throw new Error(`condition not met within ${timeoutMs} ms`);
}

async function truncate(): Promise<void> {
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE provider_messages, outbox_events, delivery_attempts, notification_jobs, recipients, campaigns, tenants CASCADE',
  );
}

async function seedEvent(): Promise<{ tenantId: string; eventId: string }> {
  const tenant = await prisma.tenant.create({
    data: { slug: `tenant-${randomUUID()}`, name: 'Acme Inc' },
  });

  const event = await prisma.outboxEvent.create({
    data: {
      id: randomUUID(),
      tenantId: tenant.id,
      type: 'NotificationSent',
      aggregateId: randomUUID(),
      payload: { channel: 'EMAIL', attempt: 1 },
      occurredAt: new Date(),
    },
  });

  return { tenantId: tenant.id, eventId: event.id };
}

beforeAll(async () => {
  await prisma.$connect();

  const connectionConfig = config();
  broker = await amqp.connect(connectionConfig.rabbitUrl);
  brokerChannel = await broker.createChannel();
  await assertDeliveryTopology(brokerChannel, config().queueMax);
});

beforeEach(async () => {
  await truncate();
  await brokerChannel.purgeQueue(EVENTS_AUDIT_QUEUE);
});

afterAll(async () => {
  await truncate();
  await brokerChannel.close();
  await broker.close();
  await prisma.$disconnect();
});

describe('OutboxRelay against Postgres and RabbitMQ', () => {
  it('publishes a committed event to the broker and marks it published', async () => {
    const { eventId, tenantId } = await seedEvent();
    const publisher = new RabbitEventPublisher(config());
    const relay = new OutboxRelay(store, publisher, { batchSize: 100, intervalMs: 1_000 });

    try {
      await expect(relay.tick()).resolves.toBe(1);

      const delivered = await waitFor(async () => {
        const message = await brokerChannel.get(EVENTS_AUDIT_QUEUE);

        return message === false ? null : message;
      });

      expect(JSON.parse(delivered.content.toString())).toMatchObject({
        id: eventId,
        type: 'NotificationSent',
        tenantId,
        payload: { channel: 'EMAIL', attempt: 1 },
      });
      brokerChannel.ack(delivered);

      const stored = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
      expect(stored.status).toBe('PUBLISHED');
      expect(stored.publishedAt).not.toBeNull();

      // Nothing left to publish on the next pass.
      await expect(relay.tick()).resolves.toBe(0);
    } finally {
      await publisher.close();
    }
  });

  it('keeps the event pending when the broker is unreachable, and retries later', async () => {
    const { eventId } = await seedEvent();
    const offline = new RabbitEventPublisher(config({ rabbitUrl: 'amqp://127.0.0.1:1' }));
    const relay = new OutboxRelay(store, offline, { batchSize: 100, intervalMs: 1_000 });

    try {
      await expect(relay.tick()).rejects.toBeTruthy();
    } finally {
      await offline.close();
    }

    const stored = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
    expect(stored.status).toBe('PENDING');
    expect(stored.attempts).toBe(1);

    // A healthy publisher drains what the outage left behind.
    const healthy = new RabbitEventPublisher(config());
    const retry = new OutboxRelay(store, healthy, { batchSize: 100, intervalMs: 1_000 });

    try {
      await expect(retry.tick()).resolves.toBe(1);
      const storedAgain = await prisma.outboxEvent.findUniqueOrThrow({ where: { id: eventId } });
      expect(storedAgain.status).toBe('PUBLISHED');
    } finally {
      await healthy.close();
    }
  });
});
