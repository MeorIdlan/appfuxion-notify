import { Logger } from '@nestjs/common';

import { logEvent } from '../../observability/structured-log.js';
import { ProviderError } from './ports.js';
import type {
  ClaimedDelivery,
  DeliveryConsumer,
  DeliveryStore,
  ProviderClient,
  ProviderRequest,
  ProviderResult,
  QueuedDelivery,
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
    const claimed = await this.store.claim(job);

    if (claimed === null) {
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

      // The aggregate counts the attempt and decides whether a retry is still allowed;
      // the store persists that decision (S4 schedules the next one).
      claimed.notification.markFailed(failure.message);
      await this.store.recordFailure(claimed, failure);

      logEvent(this.logger, 'delivery.failed', {
        tenantId: claimed.tenantId,
        campaignId: claimed.campaignId,
        notificationId: claimed.jobId,
        retryCount: claimed.notification.currentRetryCount,
        status: 'FAILED',
        channel: claimed.channel,
        attempt: claimed.attempt,
        correlationId: claimed.correlationId,
        reason: failure.message,
        retryable: failure.retryable,
      });
      return;
    }

    // The provider accepted the message. Persisting that is not part of the failure path:
    // if it throws, the broker redelivers and the conditional claim decides what happens -
    // turning a database error into a delivery failure would send a second message.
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
    });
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
