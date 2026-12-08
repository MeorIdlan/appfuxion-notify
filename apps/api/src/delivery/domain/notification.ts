import {
  canTransitionNotification,
  type Channel,
  type NotificationStatus,
} from '@appfuxion/shared';

import { domainEvent, type DomainEvent } from '../../shared/domain/domain-event.js';
import { DomainValidationError } from '../../shared/domain/errors.js';
import type { TenantId } from '../../shared/domain/tenant-id.js';

export const MAX_DELIVERY_ATTEMPTS = 5;
export const BASE_RETRY_DELAY_MS = 30_000;
export const MAX_RETRY_DELAY_MS = 30 * 60_000;

export interface NotificationSnapshot {
  id: string;
  tenantId: string;
  campaignId: string;
  recipientId: string;
  channel: Channel;
  status: NotificationStatus;
  retryCount: number;
  scheduledAt: Date;
  idempotencyKey: string;
}

export interface NotificationIdentity {
  id: string;
  tenantId: TenantId;
  campaignId: string;
  recipientId: string;
  channel: Channel;
  idempotencyKey: string;
  scheduledAt: Date;
}

/**
 * The delivery-side aggregate (FR-20): one message to one recipient, identified by its
 * idempotency key. Every status change goes through the shared transition table, so the
 * worker, the manual re-enqueue and the rule engine cannot disagree about what is legal,
 * and a delivery outcome raises the event the platform publishes.
 */
export class Notification {
  private readonly events: DomainEvent[] = [];
  private status: NotificationStatus;
  private retryCount: number;
  private scheduledAt: Date;

  private constructor(
    readonly id: string,
    readonly tenantId: TenantId,
    readonly campaignId: string,
    readonly recipientId: string,
    readonly channel: Channel,
    readonly idempotencyKey: string,
    state: { status: NotificationStatus; retryCount: number; scheduledAt: Date },
  ) {
    this.status = state.status;
    this.retryCount = state.retryCount;
    this.scheduledAt = state.scheduledAt;
  }

  static queue(identity: NotificationIdentity): Notification {
    const notification = new Notification(
      identity.id,
      identity.tenantId,
      identity.campaignId,
      identity.recipientId,
      identity.channel,
      identity.idempotencyKey,
      { status: 'PENDING', retryCount: 0, scheduledAt: identity.scheduledAt },
    );

    notification.events.push(
      domainEvent({
        type: 'NotificationQueued',
        tenantId: identity.tenantId.value,
        aggregateId: identity.id,
        occurredAt: identity.scheduledAt,
        payload: { campaignId: identity.campaignId, channel: identity.channel },
      }),
    );

    return notification;
  }

  /** Restores a notification from storage without raising anything. */
  static rehydrate(snapshot: NotificationSnapshot, tenantId: TenantId): Notification {
    return new Notification(
      snapshot.id,
      tenantId,
      snapshot.campaignId,
      snapshot.recipientId,
      snapshot.channel,
      snapshot.idempotencyKey,
      {
        status: snapshot.status,
        retryCount: snapshot.retryCount,
        scheduledAt: snapshot.scheduledAt,
      },
    );
  }

  /** A worker takes the job. A second claim on the same row is refused here, not silently. */
  claim(): void {
    this.transition('PROCESSING');
  }

  markSent(): void {
    this.transition('SENT');
    this.events.push(
      domainEvent({
        type: 'NotificationSent',
        tenantId: this.tenantId.value,
        aggregateId: this.id,
        payload: { channel: this.channel, attempt: this.retryCount + 1 },
      }),
    );
  }

  /** The provider failed. The reason travels with the event; the body never does. */
  markFailed(reason: string): void {
    this.transition('FAILED');
    this.retryCount += 1;
    this.events.push(
      domainEvent({
        type: 'NotificationFailed',
        tenantId: this.tenantId.value,
        aggregateId: this.id,
        payload: {
          reason,
          retryCount: this.retryCount,
          willRetry: this.canRetry(),
        },
      }),
    );
  }

  /**
   * Schedules the next attempt: exponential backoff from the failure count, capped, and
   * only while the budget lasts. Returns the schedule so the caller can persist it.
   */
  planRetry(now: Date): Date {
    if (!this.canRetry()) {
      throw new DomainValidationError(
        'retryCount',
        `is exhausted after ${MAX_DELIVERY_ATTEMPTS} attempts`,
      );
    }

    this.transition('PENDING');
    this.scheduledAt = new Date(now.getTime() + backoffFor(this.retryCount));

    return this.scheduledAt;
  }

  /** Quiet hours (FR-26): the rule engine holds the message until the window opens. */
  defer(until: Date): void {
    this.transition('DELAYED');
    this.scheduledAt = until;
  }

  skip(reason: string): void {
    this.transition('SKIPPED');
    this.events.push(this.ruleEvent('SKIPPED', reason));
  }

  discard(reason: string): void {
    this.transition('DISCARDED');
    this.events.push(this.ruleEvent('DISCARDED', reason));
  }

  get currentStatus(): NotificationStatus {
    return this.status;
  }

  get currentRetryCount(): number {
    return this.retryCount;
  }

  get currentScheduledAt(): Date {
    return this.scheduledAt;
  }

  canRetry(): boolean {
    return this.status === 'FAILED' && this.retryCount < MAX_DELIVERY_ATTEMPTS;
  }

  pullEvents(): DomainEvent[] {
    return this.events.splice(0, this.events.length);
  }

  private transition(to: NotificationStatus): void {
    if (!canTransitionNotification(this.status, to)) {
      throw new DomainValidationError(
        'status',
        `cannot move a notification from ${this.status} to ${to}`,
      );
    }

    this.status = to;
  }

  /**
   * A rule-engine outcome is a skip or a discard: its own event, because "the rule engine
   * decided not to send" is not the same fact as "the provider refused".
   */
  private ruleEvent(status: 'SKIPPED' | 'DISCARDED', reason: string): DomainEvent {
    return domainEvent({
      type: status === 'SKIPPED' ? 'NotificationSkipped' : 'NotificationDiscarded',
      tenantId: this.tenantId.value,
      aggregateId: this.id,
      payload: { reason, retryCount: this.retryCount },
    });
  }
}

/** 30 s, 1 min, 2 min, 4 min, 8 min… capped at 30 min. Deterministic by design. */
export function backoffFor(attempt: number): number {
  return Math.min(BASE_RETRY_DELAY_MS * 2 ** Math.max(attempt - 1, 0), MAX_RETRY_DELAY_MS);
}
