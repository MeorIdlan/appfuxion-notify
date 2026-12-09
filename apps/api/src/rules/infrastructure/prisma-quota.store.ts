import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../database/prisma.service.js';
import { QuotaStore, type TenantQuota } from '../application/quota.store.js';

/**
 * The tenant package and its usage, read together so the rule never compares a limit from
 * one moment with a count from another. Suppressed and discarded messages are not billed:
 * they were never sent.
 */
@Injectable()
export class PrismaQuotaStore extends QuotaStore {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  override async read(tenantId: string, since: Date): Promise<TenantQuota> {
    const [tenant, usedThisMonth] = await this.prisma.$transaction([
      this.prisma.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { monthlyMessageLimit: true, remainingCredits: true },
      }),
      this.prisma.notificationJob.count({
        where: {
          tenantId,
          createdAt: { gte: since },
          status: { notIn: ['SKIPPED', 'DISCARDED'] },
        },
      }),
    ]);

    return {
      monthlyMessageLimit: tenant.monthlyMessageLimit,
      remainingCredits: tenant.remainingCredits,
      usedThisMonth,
    };
  }
}
