import type { Channel } from '@appfuxion/shared';

import type { Notification } from '../domain/notification.js';

/**
 * A job in the form it travels through the broker (FR-13). The queue carries identifiers
 * only: Postgres is the system of record, so a lost or duplicated message is a retry, never
 * a lost send and never a second one.
 */
export interface QueuedDelivery {
  jobId: string;
  tenantId: string;
  campaignId: string;
  channel: Channel;
  retryCount: number;
  correlationId: string | null;
}

/** A job a worker has claimed, with everything needed to render and send it. */
export interface ClaimedDelivery {
  notification: Notification;
  jobId: string;
  tenantId: string;
  campaignId: string;
  channel: Channel;
  /** 1 for the first try, 2 for the first retry, ... */
  attempt: number;
  recipient: {
    recipientId: string;
    email: string | null;
    phone: string | null;
    /** The recipient's effective zone, resolved at ingest (FR-26). */
    timezone: string;
  };
  campaignName: string;
  template: string;
  /** A transactional campaign may send inside quiet hours (FR-26). */
  transactional: boolean;
  correlationId: string | null;
}

/** What the provider said. `messageId` is the provider's receipt, kept on the attempt row. */
export interface ProviderResult {
  messageId: string;
  provider: string;
  acceptedAt: Date;
  /** True when the provider recognised the idempotency key and did not send twice. */
  duplicate: boolean;
}

/** A provider refusal. `retryable` decides between a retry and a terminal failure. */
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly provider: string,
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export interface ProviderRequest {
  channel: Channel;
  tenantId: string;
  campaignId: string;
  jobId: string;
  attempt: number;
  idempotencyKey: string;
  correlationId: string | null;
  recipient: { recipientId: string; email: string | null; phone: string | null };
  subject: string;
  body: string;
}

/**
 * The delivery store: the only place job state is read or written. `claim` is conditional
 * on the row still being PENDING, so two workers racing on the same message cannot both
 * send it (FR-15).
 */
export abstract class DeliveryStore {
  /**
   * Leases due work to the caller; a leased job is not leased again while the lease runs.
   *
   * `channels` is the set the feeder is open for (FR-33): a channel whose queue is over the
   * high-water mark is not leased at all, because leasing it and releasing it again would let its
   * backlog - the oldest rows in the table - starve the channels that can take work.
   */
  abstract leaseDueJobs(
    limit: number,
    now: Date,
    channels?: readonly Channel[],
  ): Promise<QueuedDelivery[]>;

  /**
   * Returns jobs stuck in PROCESSING (a worker that died mid-call) to PENDING. Without
   * this a crash would park the row until someone noticed, because the claim is
   * conditional on PENDING and the redelivered message would be ignored.
   */
  abstract recoverStalled(now: Date, processingTimeoutMs: number): Promise<number>;

  /** Hands work back after a failed publish so the next pass can retry it immediately. */
  abstract releaseLease(jobIds: string[]): Promise<void>;

  /**
   * Closes campaigns that have no job left in flight. It runs as one statement on a sweep
   * rather than inside each delivery, because a per-delivery check races: two workers whose
   * jobs are the last two can each still see the other's uncommitted row and neither would
   * finish the campaign.
   */
  abstract completeFinishedCampaigns(): Promise<number>;

  /** Claims one job for this worker; null when someone else already did. */
  abstract claim(queued: QueuedDelivery): Promise<ClaimedDelivery | null>;

  abstract recordSent(claimed: ClaimedDelivery, result: ProviderResult): Promise<void>;

  abstract recordFailure(claimed: ClaimedDelivery, error: ProviderError): Promise<void>;

  /**
   * Persists a rule engine decision (FR-30) - a SKIP, DISCARD or DELAY - with the status
   * change, the scheduled moment and the events in one transaction, so a decision can never
   * be half-stored.
   */
  abstract recordRuleDecision(claimed: ClaimedDelivery): Promise<void>;

  /**
   * Persists the rule engine's or the breaker's deferral: the job is DELAYED until its
   * scheduledAt, and the feeder picks it up when it is due (FR-22, FR-26).
   */
  abstract recordDeferred(claimed: ClaimedDelivery): Promise<void>;
}

/** The broker, as the feeder and the workers see it. */
export abstract class DeliveryQueue {
  abstract publish(jobs: QueuedDelivery[]): Promise<void>;

  /**
   * How many messages the channel's queue currently holds (FR-33). The feeder reads it before each
   * pass: a queue depth is the only honest signal that the producer has outrun the provider.
   */
  abstract backlog(channel: Channel): Promise<number>;

  /**
   * Parks a job for `backoffFor(step)` on the channel's retry lane (FR-14). The delay queue
   * dead-letters it back to the channel queue when the TTL expires, so no poller is needed.
   */
  abstract publishRetry(job: QueuedDelivery, step: number): Promise<void>;

  abstract close(): Promise<void>;
}

export type DeliveryHandler = (job: QueuedDelivery) => Promise<void>;

/** A consumer group per channel; `consume` resolves only when the connection is shut down. */
export abstract class DeliveryConsumer {
  abstract consume(handler: DeliveryHandler): Promise<void>;
  abstract close(): Promise<void>;
}

/** The channel's provider adapter. One per channel keeps a broken provider contained. */
export abstract class ProviderClient {
  abstract send(request: ProviderRequest): Promise<ProviderResult>;
}

/** A refusal by the shared rate limiter; nothing was sent and nothing was claimed. */
export class RateLimiterError extends Error {
  constructor(
    message: string,
    /** How long the limiter said the next token would take, so the caller can defer by it. */
    readonly retryAfterMs: number,
  ) {
    super(message);
    this.name = 'RateLimiterError';
  }
}

/**
 * The provider quota as the workers see it (FR-16): one bucket per channel, shared by every
 * worker process, so the platform stays behind the provider's 100 requests/min no matter how
 * many replicas are running.
 */
export abstract class RateLimiter {
  /** Resolves when this worker may make one call on the channel; throws if it may not. */
  abstract acquire(channel: Channel): Promise<void>;
  abstract close(): Promise<void>;
}
