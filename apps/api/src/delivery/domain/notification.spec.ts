import { describe, expect, it } from 'vitest';

import { TenantId } from '../../shared/domain/tenant-id.js';
import {
  backoffFor,
  MAX_DELIVERY_ATTEMPTS,
  Notification,
  type NotificationSnapshot,
} from './notification.js';

const tenantId = TenantId.create('6b17db32-f358-45c1-8a4f-0d5c3c5f0f11');

function queued(): Notification {
  return Notification.queue({
    id: 'f0f0f0f0-0000-4000-8000-000000000001',
    tenantId,
    campaignId: 'c0c0c0c0-0000-4000-8000-000000000001',
    recipientId: 'person-1',
    channel: 'EMAIL',
    idempotencyKey: 'key-1',
    scheduledAt: new Date('2026-12-09T09:00:00.000Z'),
  });
}

function failedWith(
  attempts: number,
  status: NotificationSnapshot['status'] = 'FAILED',
): Notification {
  return Notification.rehydrate(
    {
      id: 'f0f0f0f0-0000-4000-8000-000000000001',
      tenantId: tenantId.value,
      campaignId: 'c0c0c0c0-0000-4000-8000-000000000001',
      recipientId: 'person-1',
      channel: 'EMAIL',
      status,
      retryCount: attempts,
      scheduledAt: new Date('2026-12-09T09:00:00.000Z'),
      idempotencyKey: 'key-1',
    },
    tenantId,
  );
}

describe('Notification', () => {
  it('queues a message as pending and says so', () => {
    const notification = queued();
    const events = notification.pullEvents();

    expect(notification.currentStatus).toBe('PENDING');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'NotificationQueued',
      tenantId: tenantId.value,
      payload: { channel: 'EMAIL' },
    });
  });

  it('claims a pending job and refuses a second claim', () => {
    const notification = queued();

    notification.claim();
    expect(notification.currentStatus).toBe('PROCESSING');
    expect(() => notification.claim()).toThrow(/PROCESSING to PROCESSING/);
  });

  it('marks a claimed job sent and raises the sent event', () => {
    const notification = queued();
    notification.claim();

    notification.markSent();

    expect(notification.currentStatus).toBe('SENT');
    expect(notification.pullEvents().map((event) => event.type)).toEqual([
      'NotificationQueued',
      'NotificationSent',
    ]);
  });

  it('refuses to send a job that was never claimed', () => {
    expect(() => queued().markSent()).toThrow(/PENDING to SENT/);
  });

  it('marks a failure, counts the attempt and says whether a retry is allowed', () => {
    const notification = queued();
    notification.claim();

    notification.markFailed('provider_timeout');

    const [, failedEvent] = notification.pullEvents();
    expect(notification.currentStatus).toBe('FAILED');
    expect(notification.currentRetryCount).toBe(1);
    expect(failedEvent).toMatchObject({
      type: 'NotificationFailed',
      payload: { reason: 'provider_timeout', retryCount: 1, willRetry: true },
    });
  });

  it('schedules a retry with exponential backoff and puts the job back in the queue', () => {
    const now = new Date('2026-12-09T10:00:00.000Z');
    const first = failedWith(1);
    const third = failedWith(3);

    expect(first.planRetry(now)).toEqual(new Date('2026-12-09T10:00:30.000Z'));
    expect(first.currentStatus).toBe('PENDING');
    expect(third.planRetry(now)).toEqual(new Date('2026-12-09T10:02:00.000Z'));
  });

  it('refuses a retry once the attempt budget is spent', () => {
    const exhausted = failedWith(MAX_DELIVERY_ATTEMPTS);

    expect(exhausted.canRetry()).toBe(false);
    expect(() => exhausted.planRetry(new Date())).toThrow(/exhausted/);
  });

  it('cannot retry a job that has not failed', () => {
    expect(queued().canRetry()).toBe(false);
  });

  it('defers a job until quiet hours end', () => {
    const notification = queued();
    const until = new Date('2026-12-09T08:00:00.000Z');

    notification.defer(until);

    expect(notification.currentStatus).toBe('DELAYED');
    expect(notification.currentScheduledAt).toEqual(until);
  });

  it('skips a suppressed recipient and discards a duplicate, each with its own event', () => {
    const suppressed = queued();
    suppressed.skip('unsubscribed');

    const duplicate = queued();
    duplicate.discard('five-minute duplicate');

    expect(suppressed.currentStatus).toBe('SKIPPED');
    expect(suppressed.pullEvents().map((event) => event.type)).toEqual([
      'NotificationQueued',
      'NotificationSkipped',
    ]);
    expect(duplicate.currentStatus).toBe('DISCARDED');
    expect(duplicate.pullEvents().map((event) => event.type)).toEqual([
      'NotificationQueued',
      'NotificationDiscarded',
    ]);
  });

  it('refuses an illegal rule-engine outcome', () => {
    const sent = failedWith(1, 'SENT');
    const skipped = failedWith(1, 'SKIPPED');

    expect(() => sent.skip('too late')).toThrow(/SENT to SKIPPED/);
    expect(() => skipped.discard('too late')).toThrow(/SKIPPED to DISCARDED/);
  });
});

describe('backoffFor', () => {
  it.each([
    [1, 30_000],
    [2, 60_000],
    [3, 120_000],
    [4, 240_000],
    [5, 480_000],
    [6, 960_000],
    [12, 30 * 60_000],
    [40, 30 * 60_000],
  ])('attempt %i waits %ims, capped at 30 minutes', (attempt, expected) => {
    expect(backoffFor(attempt)).toBe(expected);
  });
});
