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
  /** The channel set each lease was asked for, so back-pressure is visible to a test. */
  readonly leaseChannels: (readonly string[] | undefined)[] = [];

  leaseDueJobs(
    _limit: number,
    _now: Date,
    channels?: readonly QueuedDelivery['channel'][],
  ): Promise<QueuedDelivery[]> {
    this.order.push('lease');
    this.leaseChannels.push(channels);

    if (channels === undefined) {
      return Promise.resolve(this.leased);
    }

    return Promise.resolve(this.leased.filter((entry) => channels.includes(entry.channel)));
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
  /** Depth per channel; the feeder reads it before every lease. */
  readonly depths: Record<string, number> = {};
  depthError: Error | null = null;

  publish(jobs: QueuedDelivery[]): Promise<void> {
    this.published.push(jobs);

    return this.error === null ? Promise.resolve() : Promise.reject(this.error);
  }

  backlog(channel: QueuedDelivery['channel']): Promise<number> {
    if (this.depthError !== null) {
      return Promise.reject(this.depthError);
    }

    return Promise.resolve(this.depths[channel] ?? 0);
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

  it('stops feeding a channel at the high-water mark and resumes below the low-water mark', async () => {
    const { feeder, queue, store } = build();
    store.leased = [job('email-1', 'EMAIL'), job('sms-1', 'SMS')];

    queue.depths.EMAIL = config.queueHighWater;
    await feeder.tick();

    expect(store.leaseChannels.at(-1)).toEqual(['SMS', 'PUSH']);
    expect(queue.published.at(-1)?.map((entry) => entry.jobId)).toEqual(['sms-1']);

    // Still over the low-water mark: the channel stays closed, even though it is under the high mark.
    queue.depths.EMAIL = config.queueLowWater + 1;
    await feeder.tick();

    expect(store.leaseChannels.at(-1)).toEqual(['SMS', 'PUSH']);

    // Drained below the low-water mark: the channel opens again.
    queue.depths.EMAIL = config.queueLowWater - 1;
    await feeder.tick();

    expect(store.leaseChannels.at(-1)).toEqual(['EMAIL', 'SMS', 'PUSH']);
  });

  it('publishes nothing when every channel is over its high-water mark', async () => {
    const { feeder, queue, store } = build();
    store.leased = [job('a')];
    queue.depths.EMAIL = config.queueHighWater;
    queue.depths.SMS = config.queueHighWater;
    queue.depths.PUSH = config.queueHighWater;

    await expect(feeder.tick()).resolves.toBe(0);

    expect(queue.published).toEqual([]);
    expect(store.order).toEqual(['recover', 'complete']);
  });

  it('keeps the configured high-water mark until it has measured a rate', async () => {
    const { feeder, queue, store } = build();
    store.leased = [job('email-1', 'EMAIL')];
    queue.depths.EMAIL = 4_000;

    await feeder.tick(new Date('2026-12-09T10:00:00Z'));

    // 4,000 is under the configured 5,000: a cold feeder has no rate to derive from yet.
    expect(store.leaseChannels.at(-1)).toEqual(['EMAIL', 'SMS', 'PUSH']);
  });

  it('derives a lower high-water mark from the rate it actually sustains', async () => {
    const { feeder, queue, store } = build();
    store.leased = [job('email-1', 'EMAIL'), job('sms-1', 'SMS')];

    await feeder.tick(new Date('2026-12-09T10:00:00Z'));
    await feeder.tick(new Date('2026-12-09T10:00:10Z'));

    // 4 published over 10 s is 0.4/s; 0.4 x 60 s x 0.8 is below the floor, so the floor applies:
    // low-water + a batch. A 1,500-deep queue is under the configured 5,000 but over that floor.
    queue.depths.EMAIL = 1_500;
    await feeder.tick(new Date('2026-12-09T10:00:11Z'));

    expect(store.leaseChannels.at(-1)).toEqual(['SMS', 'PUSH']);
  });

  it('keeps feeding when a queue depth cannot be read', async () => {
    const { feeder, queue, store } = build();
    store.leased = [job('a')];
    queue.depthError = new Error('queue missing');

    await expect(feeder.tick()).resolves.toBe(1);

    expect(queue.published.at(-1)?.map((entry) => entry.jobId)).toEqual(['a']);
  });
});
