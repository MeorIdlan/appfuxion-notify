import { describe, expect, it } from 'vitest';

import { domainEvent, EVENT_TYPES, fromStoredEvent, toStoredEvent } from './domain-event.js';

describe('domainEvent', () => {
  it('fills the envelope with a fresh id and the current time', () => {
    const event = domainEvent({
      type: 'CampaignCreated',
      tenantId: 'tenant-1',
      aggregateId: 'campaign-1',
      payload: { name: 'Winter sale' },
    });

    expect(event.eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(event.occurredAt).toBeInstanceOf(Date);
    expect(event).toMatchObject({
      type: 'CampaignCreated',
      tenantId: 'tenant-1',
      aggregateId: 'campaign-1',
      payload: { name: 'Winter sale' },
    });
  });

  it('keeps an id and time the caller supplies, so a replay is the same event', () => {
    const occurredAt = new Date('2026-12-09T10:00:00.000Z');
    const event = domainEvent({
      type: 'NotificationSent',
      tenantId: 'tenant-1',
      aggregateId: 'notification-1',
      payload: {},
      occurredAt,
      eventId: '11111111-1111-4111-8111-111111111111',
    });

    expect(event.eventId).toBe('11111111-1111-4111-8111-111111111111');
    expect(event.occurredAt).toBe(occurredAt);
  });

  it('lists every event the platform publishes', () => {
    expect(EVENT_TYPES).toEqual([
      'CampaignCreated',
      'CampaignIngestCompleted',
      'CampaignRetriesRequested',
      'NotificationQueued',
      'NotificationSent',
      'NotificationFailed',
      'NotificationSkipped',
      'NotificationDiscarded',
    ]);
  });

  it('survives a round trip through the outbox representation', () => {
    const event = domainEvent({
      type: 'NotificationFailed',
      tenantId: 'tenant-1',
      aggregateId: 'notification-1',
      payload: { reason: 'provider_timeout', retryCount: 2 },
      occurredAt: new Date('2026-12-09T10:00:00.000Z'),
    });

    const stored = toStoredEvent(event);
    const restored = fromStoredEvent(stored);

    expect(stored.occurredAt).toBe('2026-12-09T10:00:00.000Z');
    expect(restored).toEqual(event);
  });
});
