import { Injectable } from '@nestjs/common';
import type { Channel } from '@appfuxion/shared';

import { PrismaService } from '../../database/prisma.service.js';
import type { SuppressionEntry } from '../application/suppression.store.js';
import { SuppressionStore, type SuppressionInput } from '../application/suppression.store.js';

/** Postgres as the opt-out list. Every statement is scoped by the tenant. */
@Injectable()
export class PrismaSuppressionStore extends SuppressionStore {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  override async suppressedAddresses(
    tenantId: string,
    channel: Channel,
    addresses: readonly string[],
  ): Promise<Set<string>> {
    if (addresses.length === 0) {
      return new Set();
    }

    const rows = await this.prisma.suppression.findMany({
      where: { tenantId, channel, address: { in: [...addresses] } },
      select: { address: true },
    });

    return new Set(rows.map((row) => row.address));
  }

  override async list(tenantId: string, channel?: Channel): Promise<SuppressionEntry[]> {
    const rows = await this.prisma.suppression.findMany({
      where: { tenantId, ...(channel === undefined ? {} : { channel }) },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });

    return rows.map(toEntry);
  }

  override async add(tenantId: string, input: SuppressionInput): Promise<SuppressionEntry> {
    const row = await this.prisma.suppression.upsert({
      where: {
        tenantId_channel_address: {
          tenantId,
          channel: input.channel,
          address: input.address,
        },
      },
      create: { tenantId, channel: input.channel, address: input.address, reason: input.reason },
      update: { reason: input.reason },
    });

    return toEntry(row);
  }

  override async remove(tenantId: string, id: string): Promise<boolean> {
    const deleted = await this.prisma.suppression.deleteMany({ where: { id, tenantId } });

    return deleted.count > 0;
  }
}

function toEntry(row: {
  id: string;
  channel: Channel;
  address: string;
  reason: string | null;
  createdAt: Date;
}): SuppressionEntry {
  return {
    id: row.id,
    channel: row.channel,
    address: row.address,
    reason: row.reason,
    createdAt: row.createdAt,
  };
}
