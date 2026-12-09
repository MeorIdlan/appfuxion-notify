import { Injectable } from '@nestjs/common';

import { PrismaService } from '../database/prisma.service.js';
import { OutboxStore, type PendingOutboxEvent } from './outbox.ports.js';

/**
 * Reads and settles the outbox (FR-20). The rows were written inside the state change that
 * raised them, so what is PENDING here is exactly what was committed and not yet published.
 */
@Injectable()
export class PrismaOutboxStore extends OutboxStore {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  override async pending(limit: number): Promise<PendingOutboxEvent[]> {
    const rows = await this.prisma.outboxEvent.findMany({
      where: { status: 'PENDING' },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });

    return rows.map((row) => ({
      id: row.id,
      type: row.type,
      tenantId: row.tenantId,
      aggregateId: row.aggregateId,
      payload: row.payload as Record<string, unknown>,
      occurredAt: row.occurredAt,
      attempts: row.attempts,
    }));
  }

  override async markPublished(ids: string[], at: Date): Promise<void> {
    if (ids.length === 0) {
      return;
    }

    await this.prisma.outboxEvent.updateMany({
      where: { id: { in: ids } },
      data: { status: 'PUBLISHED', publishedAt: at },
    });
  }

  override async markFailed(ids: string[]): Promise<void> {
    if (ids.length === 0) {
      return;
    }

    await this.prisma.outboxEvent.updateMany({
      where: { id: { in: ids } },
      data: { attempts: { increment: 1 } },
    });
  }
}
