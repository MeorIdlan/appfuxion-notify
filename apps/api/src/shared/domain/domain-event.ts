import { randomUUID } from 'node:crypto';

/** Every event the platform publishes (FR-20). One name per state change, not per table. */
export const EVENT_TYPES = [
  'CampaignCreated',
  'CampaignIngestCompleted',
  'CampaignRetriesRequested',
  'NotificationQueued',
  'NotificationSent',
  'NotificationFailed',
  'NotificationSkipped',
  'NotificationDiscarded',
] as const;

export type EventType = (typeof EVENT_TYPES)[number];

/**
 * The envelope every event carries. `eventId` lets a consumer deduplicate a redelivery,
 * `occurredAt` is when the aggregate changed (not when the outbox publishes), and the
 * tenant travels with the event so a consumer cannot read across tenants.
 */
export interface DomainEvent<TPayload = Record<string, unknown>> {
  eventId: string;
  type: EventType;
  occurredAt: Date;
  tenantId: string;
  aggregateId: string;
  payload: TPayload;
}

export interface DomainEventInput<TPayload> {
  type: EventType;
  tenantId: string;
  aggregateId: string;
  payload: TPayload;
  occurredAt?: Date;
  eventId?: string;
}

export function domainEvent<TPayload>(input: DomainEventInput<TPayload>): DomainEvent<TPayload> {
  return {
    eventId: input.eventId ?? randomUUID(),
    type: input.type,
    occurredAt: input.occurredAt ?? new Date(),
    tenantId: input.tenantId,
    aggregateId: input.aggregateId,
    payload: input.payload,
  };
}

/** The outbox stores the payload as JSON; this is the one serialisation both sides use. */
export interface StoredDomainEvent {
  id: string;
  type: EventType;
  occurredAt: string;
  tenantId: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}

export function toStoredEvent(event: DomainEvent): StoredDomainEvent {
  return {
    id: event.eventId,
    type: event.type,
    occurredAt: event.occurredAt.toISOString(),
    tenantId: event.tenantId,
    aggregateId: event.aggregateId,
    payload: event.payload,
  };
}

export function fromStoredEvent(stored: StoredDomainEvent): DomainEvent {
  return {
    eventId: stored.id,
    type: stored.type,
    occurredAt: new Date(stored.occurredAt),
    tenantId: stored.tenantId,
    aggregateId: stored.aggregateId,
    payload: stored.payload,
  };
}
