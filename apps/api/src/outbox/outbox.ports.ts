/** One event waiting in the outbox, in the shape the relay publishes (FR-20). */
export interface PendingOutboxEvent {
  id: string;
  type: string;
  tenantId: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  occurredAt: Date;
  attempts: number;
}

/**
 * The outbox as the relay sees it. The relay publishes what this returns and marks exactly
 * those rows, so a publish that fails leaves them PENDING with their attempt count raised
 * instead of silently dropping them.
 */
export abstract class OutboxStore {
  abstract pending(limit: number): Promise<PendingOutboxEvent[]>;
  abstract markPublished(ids: string[], at: Date): Promise<void>;
  abstract markFailed(ids: string[]): Promise<void>;
}

/** The broker, as the relay sees it. */
export abstract class EventPublisher {
  abstract publish(events: PendingOutboxEvent[]): Promise<void>;
  abstract close(): Promise<void>;
}
