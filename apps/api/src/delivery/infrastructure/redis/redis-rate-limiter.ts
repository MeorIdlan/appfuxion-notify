import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import type { Channel } from '@appfuxion/shared';
import { Redis } from 'ioredis';

import { logEvent } from '../../../observability/structured-log.js';
import { DELIVERY_CONFIG, type DeliveryConfig } from '../../delivery.config.js';
import { RateLimiter, RateLimiterError } from '../../application/ports.js';

/**
 * Token bucket, one per channel, shared through Redis (FR-16, system design 3.3).
 *
 * The whole check-and-take is one Lua script so two workers cannot both read the last token:
 * Redis runs it atomically. Tokens refill continuously (capacity over the window) rather than
 * resetting on a boundary, so a worker that has waited half a window does not get a full burst
 * the moment the clock ticks.
 */
const TAKE_TOKEN = `
local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refillPerMs = tonumber(ARGV[2])
local ttlMs = tonumber(ARGV[3])

local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)

local state = redis.call('HMGET', key, 'tokens', 'ts')
local tokens = tonumber(state[1])
local ts = tonumber(state[2])

if tokens == nil then
  -- Start empty, not full: the provider's limit is a fixed window, so a full bucket would
  -- let the first minute deliver capacity + refill (nearly 2x the limit) and the excess
  -- would come back as 429s. Filling from zero keeps the platform at the refill rate.
  tokens = 0
  ts = now
end

local elapsed = now - ts
if elapsed < 0 then elapsed = 0 end

tokens = math.min(capacity, tokens + elapsed * refillPerMs)

local waitMs = 0

if tokens >= 1 then
  tokens = tokens - 1
else
  waitMs = math.ceil((1 - tokens) / refillPerMs)
end

redis.call('HSET', key, 'tokens', tokens, 'ts', now)
redis.call('PEXPIRE', key, ttlMs)

return waitMs
`;

@Injectable()
export class RedisRateLimiter extends RateLimiter implements OnModuleDestroy {
  private readonly logger = new Logger(RedisRateLimiter.name);
  private clientPromise: Promise<Redis> | null = null;

  constructor(@Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig) {
    super();
  }

  override async acquire(channel: Channel): Promise<void> {
    const deadline = Date.now() + this.config.rateLimitMaxWaitMs;

    for (;;) {
      const waitMs = await this.take(channel);

      if (waitMs === 0) {
        return;
      }

      if (Date.now() + waitMs > deadline) {
        throw new RateLimiterError(
          `no ${channel} token within ${this.config.rateLimitMaxWaitMs} ms`,
          waitMs,
        );
      }

      await sleep(waitMs);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  async close(): Promise<void> {
    const pending = this.clientPromise;
    this.clientPromise = null;

    if (pending !== null) {
      const client = await pending.catch(() => null);

      if (client !== null) {
        client.disconnect();
      }
    }
  }

  /** 0 when a token was taken, otherwise the milliseconds until one is available. */
  private async take(channel: Channel): Promise<number> {
    // Capacity is the burst allowance, not the full rate: a bucket that can hold a whole minute's
    // quota would deliver `capacity + refill` in its first minute (or after a minute idle), nearly
    // twice the provider's fixed window. Holding `rateLimitBurst` and refilling at the remainder
    // keeps a burst plus a minute of refill at or under the quota.
    const capacity = this.config.rateLimitBurst;
    const refillPerMs =
      (this.config.rateLimitPerMinute - this.config.rateLimitBurst) / this.config.rateLimitWindowMs;
    const ttlMs = Math.max(this.config.rateLimitWindowMs * 2, 60_000);

    try {
      const client = await this.client();
      const result = await client.eval(
        TAKE_TOKEN,
        1,
        `notify:rate:${channel.toLowerCase()}`,
        capacity,
        refillPerMs,
        ttlMs,
      );

      return Number(result);
    } catch (error) {
      // Fail closed: without the shared bucket we cannot know the platform-wide rate, so we
      // do not send. The message is redelivered, not failed.
      logEvent(this.logger, 'delivery.rate_limiter.failed', {
        channel,
        status: 'UNAVAILABLE',
        reason: describe(error),
      });

      throw new RateLimiterError(
        `rate limiter unavailable: ${describe(error)}`,
        this.config.rateLimitWindowMs,
      );
    }
  }

  private async client(): Promise<Redis> {
    if (this.clientPromise === null) {
      const client = new Redis(this.config.redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
      });

      client.on('error', (error: unknown) => {
        logEvent(this.logger, 'delivery.redis.failed', { reason: describe(error) });
      });

      this.clientPromise = client
        .connect()
        .then(() => client)
        .catch((error: unknown) => {
          this.clientPromise = null;
          client.disconnect();
          throw error;
        });
    }

    return this.clientPromise;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
