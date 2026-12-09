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
  /** How long a job may sit in the broker before the feeder considers the lease lost. */
  leaseMs: number;
  /** A job stuck in PROCESSING past this age is returned to PENDING (a crashed worker). */
  processingTimeoutMs: number;
  /** In-flight messages per channel per process. */
  prefetch: number;
  /** Redis: shared token buckets and dedup keys (FR-16). */
  redisUrl: string;
  /** Tokens per channel per window; the provider's quota is the default. */
  rateLimitPerMinute: number;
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
  leaseMs: 60_000,
  processingTimeoutMs: 300_000,
  prefetch: 8,
  redisUrl: 'redis://localhost:6379',
  rateLimitPerMinute: 100,
  rateLimitWindowMs: 60_000,
  accountsPerChannel: 1,
  rateLimitMaxWaitMs: 30_000,
  breakerThreshold: 5,
  breakerOpenMs: 30_000,
  outboxBatchSize: 100,
  outboxIntervalMs: 1_000,
} as const;

export function deliveryConfig(env: NodeJS.ProcessEnv = process.env): DeliveryConfig {
  return {
    enabled: readBoolean(env.DELIVERY_WORKER_ENABLED, DEFAULTS.enabled),
    rabbitUrl: env.RABBITMQ_URL?.trim() || DEFAULTS.rabbitUrl,
    providerBaseUrl: (env.PROVIDER_BASE_URL?.trim() || DEFAULTS.providerBaseUrl).replace(/\/$/, ''),
    providerTimeoutMs: readInteger(env.PROVIDER_TIMEOUT_MS, DEFAULTS.providerTimeoutMs),
    feedBatchSize: readInteger(env.DELIVERY_FEED_BATCH, DEFAULTS.feedBatchSize),
    feedIntervalMs: readInteger(env.DELIVERY_FEED_INTERVAL_MS, DEFAULTS.feedIntervalMs),
    leaseMs: readInteger(env.DELIVERY_LEASE_MS, DEFAULTS.leaseMs),
    processingTimeoutMs: readInteger(
      env.DELIVERY_PROCESSING_TIMEOUT_MS,
      DEFAULTS.processingTimeoutMs,
    ),
    prefetch: readInteger(env.DELIVERY_PREFETCH, DEFAULTS.prefetch),
    redisUrl: env.REDIS_URL?.trim() || DEFAULTS.redisUrl,
    rateLimitPerMinute: readInteger(
      env.DELIVERY_RATE_LIMIT_PER_MINUTE,
      DEFAULTS.rateLimitPerMinute,
    ),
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
