import { describe, expect, it } from 'vitest';

import type { DeliveryConfig } from '../delivery.config.js';
import { DeliveryFeeder } from './delivery-feeder.js';
import { DeliveryQueue, DeliveryStore, type QueuedDelivery } from './ports.js';

const config: DeliveryConfig = {
  enabled: true,
  rabbitUrl: 'amqp://unused',
  providerBaseUrl: 'http://unused',
  providerTimeoutMs: 1_000,
  feedBatchSize: 2,
  feedIntervalMs: 1,
  feedInstances: 1,
  feedInstance: 0,
  leaseMs: 60_000,
  processingTimeoutMs: 300_000,
  prefetch: 1,
  redisUrl: 'redis://unused',
  rateLimitPerMinute: 100,
  rateLimitWindowMs: 60_000,
  accountsPerChannel: 1,
  rateLimitMaxWaitMs: 30_000,
  breakerThreshold: 5,
  breakerOpenMs: 30_000,
  outboxBatchSize: 100,
  outboxIntervalMs: 1_000,
};

function job(id: string, channel: QueuedDelivery['channel'] = 'EMAIL'): QueuedDelivery {
  return {
    jobId: id,
    tenantId: 'tenant-1',
    campaignId: 'campaign-1',
    channel,
    retryCount: 0,
    correlationId: null,
  };
}

class FakeStore extends DeliveryStore {
  leased: QueuedDelivery[] = [];
  recovered = 0;
  completed = 0;
  released: string[][] = [];
  readonly order: string[] = [];

  leaseDueJobs(): Promise<QueuedDelivery[]> {
    this.order.push('lease');
    return Promise.resolve(this.leased);
  }

  recoverStalled(): Promise<number> {
    this.order.push('recover');
    return Promise.resolve(this.recovered);
  }

  completeFinishedCampaigns(): Promise<number> {
    this.order.push('complete');
    return Promise.resolve(this.completed);
  }

  releaseLease(jobIds: string[]): Promise<void> {
    this.released.push(jobIds);
    return Promise.resolve();
  }

  claim(): Promise<null> {
    return Promise.resolve(null);
  }

  recordSent(): Promise<void> {
    return Promise.resolve();
  }

  recordFailure(): Promise<void> {
    return Promise.resolve();
  }

  recordDeferred(): Promise<void> {
    return Promise.resolve();
  }

  recordRuleDecision(): Promise<void> {
    return Promise.resolve();
  }
}

class FakeQueue extends DeliveryQueue {
  published: QueuedDelivery[][] = [];
  readonly retries: { job: QueuedDelivery; step: number }[] = [];
  error: Error | null = null;

  publish(jobs: QueuedDelivery[]): Promise<void> {
    this.published.push(jobs);

    return this.error === null ? Promise.resolve() : Promise.reject(this.error);
  }

  publishRetry(job: QueuedDelivery, step: number): Promise<void> {
    this.retries.push({ job, step });
    return Promise.resolve();
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

function build() {
  const store = new FakeStore();
  const queue = new FakeQueue();

  return { feeder: new DeliveryFeeder(store, queue, config), store, queue };
}

describe('DeliveryFeeder', () => {
  it('publishes the jobs it leased and reports the count', async () => {
    const { feeder, queue, store } = build();
    const jobs = [job('a'), job('b', 'SMS')];
    store.leased = jobs;

    await expect(feeder.tick(new Date('2026-12-09T00:00:00Z'))).resolves.toBe(2);
    expect(queue.published).toEqual([jobs]);
  });

  it('publishes nothing when no job is due', async () => {
    const { feeder, queue } = build();

    await expect(feeder.tick()).resolves.toBe(0);
    expect(queue.published).toEqual([]);
  });

  it('hands the leases back when the broker refuses the publish', async () => {
    const { feeder, queue, store } = build();
    store.leased = [job('a')];
    queue.error = new Error('broker unavailable');

    await expect(feeder.tick()).rejects.toThrow('broker unavailable');
    expect(store.released).toEqual([['a']]);
  });

  it('recovers stalled jobs before leasing new work', async () => {
    const { feeder, store } = build();
    store.recovered = 3;

    await feeder.tick();

    expect(store.order).toEqual(['recover', 'complete', 'lease']);
    expect(store.recovered).toBe(3);
  });
});
