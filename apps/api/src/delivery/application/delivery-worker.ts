import { Logger } from '@nestjs/common';

import { logEvent } from '../../observability/structured-log.js';
import type { ChannelCircuitBreaker } from './circuit-breaker.js';
import { ProviderError } from './ports.js';
import type {
  ClaimedDelivery,
  DeliveryConsumer,
  DeliveryQueue,
  DeliveryStore,
  ProviderClient,
  ProviderRequest,
  ProviderResult,
  QueuedDelivery,
  RateLimiter,
} from './ports.js';
import { renderTemplate } from './render-template.js';

/**
 * The delivery worker (FR-12, FR-13). One message is one job: claim it, call the channel's
 * provider, persist the outcome. The claim is conditional, so a message the broker
 * delivers twice - or two workers racing - produces one send, not two.
 */
export class DeliveryWorker {
  private readonly logger = new Logger(DeliveryWorker.name);

  constructor(
    private readonly store: DeliveryStore,
    private readonly consumer: DeliveryConsumer,
    private readonly provider: ProviderClient,
    private readonly queue: DeliveryQueue,
    private readonly limiter: RateLimiter,
    private readonly breaker: ChannelCircuitBreaker,
  ) {}

  start(): void {
    void this.consumer
      .consume((job) => this.handle(job))
      .catch((error: unknown) => {
        logEvent(this.logger, 'delivery.worker.failed', { reason: describe(error) });
      });
  }

  /** Handles one queued job. Throwing means "do not ack": the broker redelivers it. */
  async handle(job: QueuedDelivery): Promise<void> {
    // The breaker is checked before a token is spent: an open circuit means no call, so the
    // job parks in DELAYED until the window closes instead of failing or sending.
    if (!this.breaker.allow(job.channel)) {
      await this.deferWhileOpen(job);
      return;
    }

    // Take a token before touching the row: a limiter that cannot grant one (Redis down, or
    // a wait longer than the budget) must leave the job PENDING for a redelivery, not claim
    // it and then have nothing to do with it.
    await this.limiter.acquire(job.channel);

    const claimed = await this.store.claim(job);

    if (claimed === null) {
      this.breaker.releaseProbe(job.channel);
      // Another worker owns it, or it was already delivered: nothing to do, ack it.
      logEvent(this.logger, 'delivery.claim.skipped', {
        tenantId: job.tenantId,
        campaignId: job.campaignId,
        notificationId: job.jobId,
        retryCount: job.retryCount,
        status: 'NOT_PENDING',
      });
      return;
    }

    let result: ProviderResult;

    try {
      result = await this.provider.send(this.requestFor(claimed));
    } catch (error) {
      const failure = asProviderError(error, claimed.channel);

      this.breaker.recordFailure(claimed.channel, failure.retryable);

      // The aggregate counts the attempt and decides whether another one is allowed. A
      // retryable refusal with budget left goes back to PENDING on a schedule; everything
      // else is the end of the road for this message.
      claimed.notification.markFailed(failure.message);

      const willRetry = failure.retryable && claimed.notification.canRetry();
      const retryAt = willRetry ? claimed.notification.planRetry(new Date()) : null;

      await this.store.recordFailure(claimed, failure);

      logEvent(this.logger, willRetry ? 'delivery.retry.scheduled' : 'delivery.failed', {
        tenantId: claimed.tenantId,
        campaignId: claimed.campaignId,
        notificationId: claimed.jobId,
        retryCount: claimed.notification.currentRetryCount,
        status: claimed.notification.currentStatus,
        channel: claimed.channel,
        attempt: claimed.attempt,
        correlationId: claimed.correlationId,
        reason: failure.message,
        retryable: failure.retryable,
        ...(retryAt === null ? {} : { retryAt: retryAt.toISOString() }),
      });

      if (retryAt !== null) {
        await this.parkRetry(claimed, claimed.notification.currentRetryCount);
      }

      return;
    }

    // The provider accepted the message. Persisting that is not part of the failure path:
    // if it throws, the broker redelivers and the conditional claim decides what happens -
    // turning a database error into a delivery failure would send a second message.
    this.breaker.recordSuccess(claimed.channel);
    claimed.notification.markSent();
    await this.store.recordSent(claimed, result);

    logEvent(this.logger, 'delivery.sent', {
      tenantId: claimed.tenantId,
      campaignId: claimed.campaignId,
      notificationId: claimed.jobId,
      retryCount: claimed.notification.currentRetryCount,
      status: 'SENT',
      channel: claimed.channel,
      attempt: claimed.attempt,
      correlationId: claimed.correlationId,
      duplicate: result.duplicate,
    });
  }

  /**
   * The circuit is open: the job is claimed only to be parked, so it keeps its idempotency
   * key and its retry budget, and the feeder picks it up when the window closes.
   */
  private async deferWhileOpen(job: QueuedDelivery): Promise<void> {
    const claimed = await this.store.claim(job);

    if (claimed === null) {
      return;
    }

    const until = new Date(Date.now() + this.breaker.openMs);
    claimed.notification.defer(until);
    await this.store.recordDeferred(claimed);

    logEvent(this.logger, 'delivery.deferred', {
      tenantId: claimed.tenantId,
      campaignId: claimed.campaignId,
      notificationId: claimed.jobId,
      retryCount: claimed.notification.currentRetryCount,
      status: 'DELAYED',
      channel: claimed.channel,
      correlationId: claimed.correlationId,
      retryAt: until.toISOString(),
      reason: 'circuit open',
    });
  }

  /**
   * Parks the job on the retry lane for its backoff step. A failed publish is not fatal:
   * the row is already PENDING with its scheduledAt, so the feeder publishes it when due.
   */
  private async parkRetry(claimed: ClaimedDelivery, step: number): Promise<void> {
    try {
      await this.queue.publishRetry(
        {
          jobId: claimed.jobId,
          tenantId: claimed.tenantId,
          campaignId: claimed.campaignId,
          channel: claimed.channel,
          retryCount: step,
          correlationId: claimed.correlationId,
        },
        step,
      );
    } catch (error) {
      logEvent(this.logger, 'delivery.retry.publish_failed', {
        tenantId: claimed.tenantId,
        campaignId: claimed.campaignId,
        notificationId: claimed.jobId,
        retryCount: step,
        status: 'PENDING',
        reason: describe(error),
      });
    }
  }

  private requestFor(claimed: ClaimedDelivery): ProviderRequest {
    const values = { recipientId: claimed.recipient.recipientId };

    return {
      channel: claimed.channel,
      tenantId: claimed.tenantId,
      campaignId: claimed.campaignId,
      jobId: claimed.jobId,
      attempt: claimed.attempt,
      idempotencyKey: claimed.notification.idempotencyKey,
      correlationId: claimed.correlationId,
      recipient: {
        recipientId: claimed.recipient.recipientId,
        email: claimed.recipient.email,
        phone: claimed.recipient.phone,
      },
      subject: claimed.campaignName,
      body: renderTemplate(claimed.template, values),
    };
  }
}

/** Anything the provider adapter throws is a provider failure; anything else is a bug. */
function asProviderError(error: unknown, channel: string): ProviderError {
  if (error instanceof ProviderError) {
    return error;
  }

  return new ProviderError(describe(error), true, channel.toLowerCase());
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
