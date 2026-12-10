import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CHANNELS } from '@appfuxion/shared';

import type { DeliveryConfig } from '../src/delivery/delivery.config.js';
import { RateLimiterError } from '../src/delivery/application/ports.js';
import { RedisRateLimiter } from '../src/delivery/infrastructure/redis/redis-rate-limiter.js';

const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';

function config(overrides: Partial<DeliveryConfig> = {}): DeliveryConfig {
  return {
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
    redisUrl,
    rateLimitPerMinute: 10,
    rateLimitBurst: 2,
    rateLimitWindowMs: 1_000,
    accountsPerChannel: 1,
    rateLimitMaxWaitMs: 3_000,
    breakerThreshold: 5,
    breakerOpenMs: 30_000,
    outboxBatchSize: 100,
    outboxIntervalMs: 1_000,
    ...overrides,
  };
}

const keys = CHANNELS.map((channel) => `notify:rate:${channel.toLowerCase()}`);

describe('RedisRateLimiter', () => {
  let redis: Redis;
  let limiter: RedisRateLimiter;

  beforeAll(async () => {
    redis = new Redis(redisUrl);
    await redis.ping();
  });

  beforeEach(async () => {
    await redis.del(...keys);
    limiter = new RedisRateLimiter(config());
  });

  afterAll(async () => {
    await redis.del(...keys);
    await limiter?.close();
    await redis.quit();
  });

  it('refills from zero at the reduced rate instead of bursting at startup', async () => {
    const startedAt = Date.now();

    // The bucket starts empty and refills at (rate − burst) = 8 per second, so the first token
    // waits a full refill interval (~125 ms) rather than being granted from a pre-filled bucket.
    await limiter.acquire('EMAIL');
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(80);

    // A second token waits another interval: the platform never bursts above the rate.
    await limiter.acquire('EMAIL');
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(200);
  });

  it('never grants more than the burst allowance in one burst', async () => {
    // First token initializes the empty bucket and drains it, so the idle that follows actually
    // refills the (already created) key up to its capacity.
    await limiter.acquire('EMAIL');
    await new Promise((resolve) => setTimeout(resolve, 400));

    const startedAt = Date.now();
    // Up to the burst allowance (2) is granted immediately from the accumulated refill…
    await limiter.acquire('EMAIL');
    await limiter.acquire('EMAIL');
    // …and a third has to wait for the next refill, so the bucket never holds a full rate's worth.
    await limiter.acquire('EMAIL');
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(80);
  });

  it('shares the bucket between workers', async () => {
    const other = new RedisRateLimiter(config());
    const startedAt = Date.now();

    try {
      await limiter.acquire('SMS');
      await limiter.acquire('SMS');

      // A second worker process sees the same key, so it must wait too.
      await other.acquire('SMS');

      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(100);
    } finally {
      await other.close();
    }
  });

  it('keeps one bucket per channel', async () => {
    await limiter.acquire('EMAIL');

    // Only EMAIL's key was touched: each channel refills its own independent bucket.
    expect(await redis.exists('notify:rate:email')).toBe(1);
    expect(await redis.exists('notify:rate:push')).toBe(0);
    expect(await redis.exists('notify:rate:sms')).toBe(0);
  });

  it('refuses rather than blocking forever when the wait would exceed the budget', async () => {
    const impatient = new RedisRateLimiter(
      config({ rateLimitPerMinute: 10, rateLimitWindowMs: 10_000, rateLimitMaxWaitMs: 100 }),
    );

    try {
      // The bucket starts empty and one token needs over a second to refill, which is far past
      // the 100 ms budget, so it refuses instead of blocking.
      await expect(impatient.acquire('PUSH')).rejects.toBeInstanceOf(RateLimiterError);
    } finally {
      await impatient.close();
    }
  });

  it('fails closed when Redis is unreachable', async () => {
    const offline = new RedisRateLimiter(
      config({ redisUrl: 'redis://127.0.0.1:1', rateLimitMaxWaitMs: 500 }),
    );

    try {
      await expect(offline.acquire('EMAIL')).rejects.toBeInstanceOf(RateLimiterError);
    } finally {
      await offline.close();
    }
  });
});
