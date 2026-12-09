import { Inject, Logger } from '@nestjs/common';

import { logEvent } from '../../observability/structured-log.js';
import { renderTemplate } from '../../shared/domain/render-template.js';
import type { NotificationRuleContext } from '../../rules/domain/contexts.js';
import { NOTIFICATION_RULE_ENGINE } from '../../rules/rules.module.js';
import { RuleEngine, type RuleDecision } from '../../rules/domain/rule.js';
import type { ChannelCircuitBreaker } from './circuit-breaker.js';
import { ProviderError, RateLimiterError } from './ports.js';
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
    @Inject(NOTIFICATION_RULE_ENGINE)
    private readonly rules: RuleEngine<NotificationRuleContext>,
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

    // Take a token before touching the row: a limiter that cannot grant one (Redis down, or a
    // wait longer than the budget) must leave the job PENDING for a redelivery, not claim it and
    // then have nothing to do with it.
    try {
      await this.limiter.acquire(job.channel);
    } catch (error) {
      if (error instanceof RateLimiterError) {
        await this.deferWhileLimited(job, error);
        return;
      }

      throw error;
    }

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

    // The rule engine decides on the claimed message, before any provider work: a rule that
    // skips, discards or defers ends the attempt here and persists its decision, which is
    // the one place a rule can change a job's state.
    const decision = await this.rules.evaluate(this.ruleContextFor(claimed));

    if (decision.action !== 'ALLOW') {
      // A rule decision ends the attempt without calling the provider, so a probe that was
      // granted for this channel must be released here or the circuit would stay open.
      this.breaker.releaseProbe(claimed.channel);
      await this.recordRuleDecision(claimed, decision);
      return;
    }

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
   * The quota is spent (FR-33). The job goes back to the database with a scheduled time instead of
   * being nacked: a nack makes the broker redeliver immediately, so the worker would spin through
   * its prefetch while the only thing that matters - the next token - is still a minute away. The
   * deferral costs nothing and the feeder brings the job back when it is due.
   */
  private async deferWhileLimited(job: QueuedDelivery, error: RateLimiterError): Promise<void> {
    // The token was never taken, so the provider was never called: a probe granted for this
    // channel must be released or the circuit stays open even though nothing was tried.
    this.breaker.releaseProbe(job.channel);

    const claimed = await this.store.claim(job);

    if (claimed === null) {
      // Another worker owns it, or it was already delivered: nothing is owed, so ack it.
      return;
    }

    const until = new Date(Date.now() + clampRetry(error.retryAfterMs));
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
      reason: error.message,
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
      body: this.bodyFor(claimed),
    };
  }

  /** The message exactly as the provider would receive it; dedup fingerprints this. */
  private bodyFor(claimed: ClaimedDelivery): string {
    return renderTemplate(claimed.template, { recipientId: claimed.recipient.recipientId });
  }

  private ruleContextFor(claimed: ClaimedDelivery): NotificationRuleContext {
    return {
      tenantId: claimed.tenantId,
      campaignId: claimed.campaignId,
      jobId: claimed.jobId,
      attempt: claimed.attempt,
      channel: claimed.channel,
      recipient: claimed.recipient,
      template: claimed.template,
      body: this.bodyFor(claimed),
      transactional: claimed.transactional,
      now: new Date(),
    };
  }

  /**
   * Applies a rule's decision to the aggregate and persists it in one transaction. A SKIP
   * and a DISCARD are terminal and raise their own event; a DELAY keeps the message and its
   * retry budget for the feeder to pick up at its scheduled moment.
   */
  private async recordRuleDecision(
    claimed: ClaimedDelivery,
    decision: RuleDecision,
  ): Promise<void> {
    switch (decision.action) {
      case 'ALLOW':
        return;
      case 'SKIP':
        claimed.notification.skip(decision.reason);
        break;
      case 'DISCARD':
        claimed.notification.discard(decision.reason);
        break;
      case 'DELAY':
        if (decision.delayUntil === undefined) {
          throw new Error(`rule ${decision.rule} returned DELAY without delayUntil`);
        }
        claimed.notification.defer(decision.delayUntil);
        break;
      case 'REJECT':
        throw new Error(`rule ${decision.rule} cannot reject one notification`);
    }

    await this.store.recordRuleDecision(claimed);

    logEvent(this.logger, `delivery.rule.${decision.action.toLowerCase()}`, {
      tenantId: claimed.tenantId,
      campaignId: claimed.campaignId,
      notificationId: claimed.jobId,
      retryCount: claimed.notification.currentRetryCount,
      status: claimed.notification.currentStatus,
      channel: claimed.channel,
      correlationId: claimed.correlationId,
      rule: decision.rule,
      reason: decision.reason,
      ...(decision.delayUntil === undefined
        ? {}
        : { scheduledAt: decision.delayUntil.toISOString() }),
    });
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

/**
 * A deferral has to be long enough not to spin and short enough to notice the bucket refilling: one
 * second at the floor, fifteen minutes at the ceiling, whatever the limiter said in between.
 */
function clampRetry(retryAfterMs: number): number {
  if (!Number.isFinite(retryAfterMs)) {
    return 60_000;
  }

  return Math.min(Math.max(Math.ceil(retryAfterMs), 1_000), 15 * 60_000);
}
