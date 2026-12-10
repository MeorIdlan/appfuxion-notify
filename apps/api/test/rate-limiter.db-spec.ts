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
    rateLimitPerMinute: 2,
    rateLimitWindowMs: 300,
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

  it('refills from zero at the configured rate instead of bursting at startup', async () => {
    const startedAt = Date.now();

    // The bucket starts empty, so the first token waits a full refill interval (~150 ms for
    // 2 tokens per 300 ms) instead of being granted instantly from a pre-filled bucket.
    await limiter.acquire('EMAIL');
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(100);

    // A second token waits another interval: the platform never bursts above the rate.
    await limiter.acquire('EMAIL');
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(250);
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
      config({ rateLimitPerMinute: 1, rateLimitWindowMs: 10_000, rateLimitMaxWaitMs: 100 }),
    );

    try {
      // The bucket starts empty and one token needs the full 10 s window to refill, which is
      // far past the 100 ms budget, so it refuses instead of blocking.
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
