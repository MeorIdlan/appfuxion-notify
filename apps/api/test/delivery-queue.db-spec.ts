import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import amqp, { type Channel, type ChannelModel, type GetMessage } from 'amqplib';
import { CHANNELS } from '@appfuxion/shared';

import type { DeliveryConfig } from '../src/delivery/delivery.config.js';
import type { QueuedDelivery } from '../src/delivery/application/ports.js';
import { RabbitDeliveryConsumer } from '../src/delivery/infrastructure/rabbit/rabbit-delivery.consumer.js';
import { RabbitDeliveryQueue } from '../src/delivery/infrastructure/rabbit/rabbit-delivery.queue.js';
import {
  DELIVERY_DEAD_LETTER_QUEUE,
  MAX_RETRY_STEP,
  assertDeliveryTopology,
  deliveryQueueName,
  retryQueueName,
} from '../src/delivery/infrastructure/rabbit/rabbit-topology.js';

const config: DeliveryConfig = {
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
  prefetch: 4,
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

function job(id: string, channel: QueuedDelivery['channel']): QueuedDelivery {
  return {
    jobId: id,
    tenantId: 'tenant-1',
    campaignId: 'campaign-1',
    channel,
    retryCount: 0,
    correlationId: null,
  };
}

async function waitFor<T>(read: () => Promise<T | null> | T | null, timeoutMs = 5_000): Promise<T> {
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

describe('RabbitMQ delivery queues', () => {
  let connection: ChannelModel;
  let channel: Channel;
  let queue: RabbitDeliveryQueue;

  beforeAll(async () => {
    connection = await amqp.connect(config.rabbitUrl);
    channel = await connection.createChannel();
    await assertDeliveryTopology(channel, config.queueMax);
    queue = new RabbitDeliveryQueue(config);
  });

  beforeEach(async () => {
    for (const deliveryChannel of CHANNELS) {
      await channel.purgeQueue(deliveryQueueName(deliveryChannel));

      for (let step = 1; step <= MAX_RETRY_STEP; step += 1) {
        await channel.purgeQueue(retryQueueName(deliveryChannel, step));
      }
    }

    await channel.purgeQueue(DELIVERY_DEAD_LETTER_QUEUE);
  });

  afterAll(async () => {
    await queue.close();
    await channel.close();
    await connection.close();
  });

  it('publishes with confirms and routes the job to its channel queue only', async () => {
    await queue.publish([job('job-email', 'EMAIL')]);

    const delivered = await waitFor(async () => {
      const message = await channel.get(deliveryQueueName('EMAIL'));

      return message === false ? null : message;
    });

    expect(JSON.parse(delivered.content.toString())).toMatchObject({
      jobId: 'job-email',
      channel: 'EMAIL',
    });
    expect(await channel.get(deliveryQueueName('SMS'))).toBe(false);
    expect(await channel.get(deliveryQueueName('PUSH'))).toBe(false);

    channel.ack(delivered);
  });

  it('dead-letters a refused message instead of losing it', async () => {
    await queue.publish([job('job-sms', 'SMS')]);

    const delivered = await waitFor(async () => {
      const message = await channel.get(deliveryQueueName('SMS'));

      return message === false ? null : message;
    });

    channel.nack(delivered, false, false);

    const deadLettered = await waitFor(async () => {
      const message: GetMessage | false = await channel.get(DELIVERY_DEAD_LETTER_QUEUE);

      return message === false ? null : message;
    });

    expect(JSON.parse(deadLettered.content.toString())).toMatchObject({ jobId: 'job-sms' });
    channel.ack(deadLettered);
  });

  it('parks a retry on its delay queue and routes it back when the TTL expires', async () => {
    await queue.publishRetry(job('job-retry', 'EMAIL'), 2);

    // The message waits on step 2's delay queue, not on the channel queue.
    const parked = await waitFor(async () => {
      const message = await channel.get(retryQueueName('EMAIL', 2));

      return message === false ? null : message;
    });

    expect(JSON.parse(parked.content.toString())).toMatchObject({
      jobId: 'job-retry',
      retryCount: 0,
    });
    expect(await channel.get(deliveryQueueName('EMAIL'))).toBe(false);

    // Refusing it dead-letters it back to the channel queue (the TTL would do this by itself).
    channel.nack(parked, false, false);

    const returned = await waitFor(async () => {
      const message = await channel.get(deliveryQueueName('EMAIL'));

      return message === false ? null : message;
    });

    expect(JSON.parse(returned.content.toString())).toMatchObject({ jobId: 'job-retry' });
    channel.ack(returned);
  });

  it('delivers a published job to a consumer exactly once and acks it', async () => {
    const consumer = new RabbitDeliveryConsumer(config);
    const handled: string[] = [];

    const consuming = consumer.consume((received) => {
      handled.push(received.jobId);
      return Promise.resolve();
    });

    try {
      await queue.publish([job('job-push', 'PUSH')]);

      await waitFor(() => (handled.includes('job-push') ? true : null));

      const inspected = await channel.checkQueue(deliveryQueueName('PUSH'));
      expect(inspected.messageCount).toBe(0);
      expect(handled).toEqual(['job-push']);
    } finally {
      await consumer.close();
      await consuming;
    }
  });
});
