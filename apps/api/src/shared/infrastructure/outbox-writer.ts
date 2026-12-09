import type { Prisma } from '../../generated/prisma/client.js';
import { toStoredEvent, type DomainEvent } from '../domain/domain-event.js';

/**
 * Writes events into the transactional outbox (FR-20). It belongs to the shared kernel
 * because both bounded contexts append events, and it is always called with the
 * transaction client of the state change it describes - which is what makes "committed
 * but not published" impossible: the row and the event share one commit.
 */
export async function appendEvents(
  tx: Prisma.TransactionClient,
  events: DomainEvent[],
): Promise<void> {
  if (events.length === 0) {
    return;
  }

  await tx.outboxEvent.createMany({
    data: events.map((event) => {
      const stored = toStoredEvent(event);

      return {
        id: stored.id,
        tenantId: stored.tenantId,
        type: stored.type,
        aggregateId: stored.aggregateId,
        payload: stored.payload as Prisma.InputJsonObject,
        occurredAt: event.occurredAt,
      };
    }),
  });
}
