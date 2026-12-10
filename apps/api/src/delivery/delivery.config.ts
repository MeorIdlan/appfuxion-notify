import { assertFeedAssignment } from '../shared/domain/shard.js';

export const DELIVERY_CONFIG = 'DELIVERY_CONFIG';

/**
 * Delivery runtime settings (FR-13). Every knob has a safe default so the API boots
 * without a broker; the worker is opt-in because a process that cannot reach RabbitMQ
 * should still serve HTTP rather than fail to start.
 */
export interface DeliveryConfig {
  /** Whether this process runs the feeder and the workers. */
  enabled: boolean;
  rabbitUrl: string;
  /** Where the simulated providers listen; the worker calls them over HTTP (FR-11). */
  providerBaseUrl: string;
  providerTimeoutMs: number;
  /** Jobs leased and published per feeder pass. */
  feedBatchSize: number;
  /** Pause between passes that found nothing (or less than a full batch). */
  feedIntervalMs: number;
  /**
   * How many feeder processes split the job table (FR-32). One instance takes every shard and
   * behaves exactly as a single feeder always has; N instances take disjoint shards.
   */
  feedInstances: number;
  /** Which of those processes this one is: 0 .. feedInstances-1. */
  feedInstance: number;
  /** How long a job may sit in the broker before the feeder considers the lease lost. */
  leaseMs: number;
  /** A job stuck in PROCESSING past this age is returned to PENDING (a crashed worker). */
  processingTimeoutMs: number;
  /** In-flight messages per channel per process. */
  prefetch: number;
  /**
   * Back-pressure (FR-33). A delivery queue is a buffer, and an unbounded buffer hides a mismatch:
   * the broker refuses a publish past `queueMax` (overflow dead-letters), and the feeder stops
   * feeding a channel between `queueLowWater` and `queueHighWater` so it does not oscillate.
   */
  queueMax: number;
  queueHighWater: number;
  queueLowWater: number;
  /**
   * The longest a tenant's in-flight backlog may take to drain, in minutes, before an upload is
   * refused with 429 and a Retry-After. At 100/min an account drains 144k a day, so the default
   * (14 days) is the ceiling of what one account, one channel can promise.
   */
  maxBacklogMinutes: number;
  /**
   * How much of a lease the queue may hold (FR-33). The feeder derives each channel's high-water
   * mark from its measured publish rate and `leaseMs`, times this factor: at 1 the backlog is a full
   * lease of work, so a message's lease could expire just before it is consumed.
   */
  queueBacklogSafety: number;
  /** Redis: shared token buckets and dedup keys (FR-16). */
  redisUrl: string;
  /** The provider's per-minute quota per channel: the ceiling the platform must stay under. */
  rateLimitPerMinute: number;
  /**
   * The bucket's burst allowance (its capacity). The sustained refill rate is
   * `rateLimitPerMinute − rateLimitBurst`, so a full bucket plus one minute of refill never
   * exceeds the provider's fixed window — a bucket whose capacity equals the rate would allow
   * nearly twice the quota in its first minute (or after a minute idle).
   */
  rateLimitBurst: number;
  /** The window the bucket refills over. */
  rateLimitWindowMs: number;
  /**
   * Provider accounts behind each channel (FR-31). The bucket rate is per account, so the
   * platform's ceiling is `rateLimitPerMinute × accountsPerChannel`; the finish estimate and
   * the backlog bound are computed from that, not from a measured rate.
   */
  accountsPerChannel: number;
  /** How long a worker may wait for a token before giving the message back. */
  rateLimitMaxWaitMs: number;
  /** Consecutive retryable failures before a channel's circuit opens (FR-22). */
  breakerThreshold: number;
  /** How long the circuit stays open before one probe is allowed. */
  breakerOpenMs: number;
  /** Events published per outbox relay pass. */
  outboxBatchSize: number;
  /** Pause between relay passes that found nothing. */
  outboxIntervalMs: number;
}

const DEFAULTS = {
  enabled: false,
  rabbitUrl: 'amqp://guest:guest@localhost:5672',
  providerBaseUrl: 'http://localhost:3000',
  providerTimeoutMs: 5_000,
  feedBatchSize: 200,
  feedIntervalMs: 1_000,
  feedInstances: 1,
  feedInstance: 0,
  leaseMs: 60_000,
  processingTimeoutMs: 300_000,
  prefetch: 8,
  queueMax: 20_000,
  queueHighWater: 5_000,
  queueLowWater: 1_000,
  maxBacklogMinutes: 20_160,
  queueBacklogSafety: 0.8,
  redisUrl: 'redis://localhost:6379',
  rateLimitPerMinute: 100,
  rateLimitBurst: 5,
  rateLimitWindowMs: 60_000,
  accountsPerChannel: 1,
  rateLimitMaxWaitMs: 30_000,
  breakerThreshold: 5,
  breakerOpenMs: 30_000,
  outboxBatchSize: 100,
  outboxIntervalMs: 1_000,
} as const;

export function deliveryConfig(env: NodeJS.ProcessEnv = process.env): DeliveryConfig {
  const feedInstances = readInteger(env.DELIVERY_FEED_INSTANCES, DEFAULTS.feedInstances);
  const feedInstance = readCount(env.DELIVERY_FEED_INSTANCE, DEFAULTS.feedInstance);

  // An overlapping or idle assignment is a deployment mistake; fail here, where the message can
  // name both numbers, rather than as work nobody leases.
  assertFeedAssignment(feedInstance, feedInstances);

  const queueMax = readInteger(env.DELIVERY_QUEUE_MAX, DEFAULTS.queueMax);
  const queueHighWater = readInteger(env.DELIVERY_QUEUE_HIGH_WATER, DEFAULTS.queueHighWater);
  const queueLowWater = readCount(env.DELIVERY_QUEUE_LOW_WATER, DEFAULTS.queueLowWater);
  const queueBacklogSafety = readFraction(
    env.DELIVERY_QUEUE_BACKLOG_SAFETY,
    DEFAULTS.queueBacklogSafety,
  );

  // low < high <= max, or the feeder either oscillates on every message or feeds a queue that the
  // broker is about to start refusing.
  if (!(queueLowWater < queueHighWater && queueHighWater <= queueMax)) {
    throw new Error(
      `back-pressure thresholds must satisfy 0 <= DELIVERY_QUEUE_LOW_WATER (${String(queueLowWater)}) ` +
        `< DELIVERY_QUEUE_HIGH_WATER (${String(queueHighWater)}) <= DELIVERY_QUEUE_MAX (${String(queueMax)})`,
    );
  }

  if (!(queueBacklogSafety > 0 && queueBacklogSafety <= 1)) {
    throw new Error(
      `DELIVERY_QUEUE_BACKLOG_SAFETY must be greater than 0 and at most 1, got ${String(queueBacklogSafety)}`,
    );
  }

  const rateLimitPerMinute = readInteger(
    env.DELIVERY_RATE_LIMIT_PER_MINUTE,
    DEFAULTS.rateLimitPerMinute,
  );
  const rateLimitBurst = readInteger(env.DELIVERY_RATE_LIMIT_BURST, DEFAULTS.rateLimitBurst);

  // The bucket's capacity plus one minute of refill must stay under the provider's fixed window,
  // or the platform bursts past the quota and the excess comes back as 429s.
  if (rateLimitBurst >= rateLimitPerMinute) {
    throw new Error(
      `DELIVERY_RATE_LIMIT_BURST (${String(rateLimitBurst)}) must be less than ` +
        `DELIVERY_RATE_LIMIT_PER_MINUTE (${String(rateLimitPerMinute)})`,
    );
  }

  return {
    enabled: readBoolean(env.DELIVERY_WORKER_ENABLED, DEFAULTS.enabled),
    rabbitUrl: env.RABBITMQ_URL?.trim() || DEFAULTS.rabbitUrl,
    providerBaseUrl: (env.PROVIDER_BASE_URL?.trim() || DEFAULTS.providerBaseUrl).replace(/\/$/, ''),
    providerTimeoutMs: readInteger(env.PROVIDER_TIMEOUT_MS, DEFAULTS.providerTimeoutMs),
    feedBatchSize: readInteger(env.DELIVERY_FEED_BATCH, DEFAULTS.feedBatchSize),
    feedIntervalMs: readInteger(env.DELIVERY_FEED_INTERVAL_MS, DEFAULTS.feedIntervalMs),
    feedInstances,
    feedInstance,
    leaseMs: readInteger(env.DELIVERY_LEASE_MS, DEFAULTS.leaseMs),
    processingTimeoutMs: readInteger(
      env.DELIVERY_PROCESSING_TIMEOUT_MS,
      DEFAULTS.processingTimeoutMs,
    ),
    prefetch: readInteger(env.DELIVERY_PREFETCH, DEFAULTS.prefetch),
    queueMax,
    queueHighWater,
    queueLowWater,
    maxBacklogMinutes: readInteger(env.DELIVERY_MAX_BACKLOG_MINUTES, DEFAULTS.maxBacklogMinutes),
    queueBacklogSafety,
    redisUrl: env.REDIS_URL?.trim() || DEFAULTS.redisUrl,
    rateLimitPerMinute,
    rateLimitBurst,
    rateLimitWindowMs: readInteger(env.DELIVERY_RATE_LIMIT_WINDOW_MS, DEFAULTS.rateLimitWindowMs),
    accountsPerChannel: readInteger(env.DELIVERY_ACCOUNTS_PER_CHANNEL, DEFAULTS.accountsPerChannel),
    rateLimitMaxWaitMs: readInteger(
      env.DELIVERY_RATE_LIMIT_MAX_WAIT_MS,
      DEFAULTS.rateLimitMaxWaitMs,
    ),
    breakerThreshold: readInteger(env.DELIVERY_BREAKER_THRESHOLD, DEFAULTS.breakerThreshold),
    breakerOpenMs: readInteger(env.DELIVERY_BREAKER_OPEN_MS, DEFAULTS.breakerOpenMs),
    outboxBatchSize: readInteger(env.OUTBOX_BATCH_SIZE, DEFAULTS.outboxBatchSize),
    outboxIntervalMs: readInteger(env.OUTBOX_INTERVAL_MS, DEFAULTS.outboxIntervalMs),
  };
}

function readBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }

  return ['1', 'true', 'yes', 'on'].includes(value.trim().toLowerCase());
}

function readInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);

  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/** Zero is a legal value here (instance 0), so this reader accepts it. */
function readCount(value: string | undefined, fallback: number): number {
  const parsed = Number(value);

  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

/** A ratio in (0, 1] such as the backlog safety factor. */
function readFraction(value: string | undefined, fallback: number): number {
  const parsed = Number(value);

  return Number.isFinite(parsed) && parsed > 0 && parsed <= 1 ? parsed : fallback;
}
