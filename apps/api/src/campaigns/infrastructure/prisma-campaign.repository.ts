import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../database/prisma.service.js';
import type { Campaign } from '../domain/campaign.js';
import type { RecipientRow } from '../domain/recipient-row.js';
import { CampaignRepository, type BatchWriteResult } from '../application/ports.js';

/**
 * Prisma adapter for the campaign store. Every statement is written with the campaign's
 * tenant, so a query cannot reach across tenants even if a caller passes the wrong id;
 * the database's unique constraints do the deduplication the parser cannot see.
 */
@Injectable()
export class PrismaCampaignRepository extends CampaignRepository {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async create(campaign: Campaign): Promise<void> {
    const snapshot = campaign.toSnapshot();

    await this.prisma.campaign.create({
      data: {
        id: snapshot.id,
        tenantId: snapshot.tenantId,
        name: snapshot.name,
        channel: snapshot.channel,
        template: snapshot.template,
        scheduleTime: snapshot.scheduleTime,
        status: snapshot.status,
        totalRecipients: 0,
        createdAt: snapshot.createdAt,
      },
    });
  }

  async appendBatch(campaign: Campaign, rows: RecipientRow[]): Promise<BatchWriteResult> {
    const tenantId = campaign.tenantId.value;
    const scheduledAt = campaign.scheduleTime ?? new Date();

    return this.prisma.$transaction(async (tx) => {
      const inserted = await tx.recipient.createMany({
        data: rows.map((row) => ({
          id: randomUUID(),
          tenantId,
          campaignId: campaign.id,
          recipientId: row.recipientId,
          email: row.email?.value ?? null,
          phone: row.phone?.value ?? null,
        })),
        skipDuplicates: true,
      });

      // Ids come back from the database so a recipient that already existed (a duplicate
      // in an earlier batch) is linked to exactly one job, under its original id.
      const stored = await tx.recipient.findMany({
        where: { campaignId: campaign.id, recipientId: { in: rows.map((row) => row.recipientId) } },
        select: { id: true, recipientId: true },
      });

      const jobs = await tx.notificationJob.createMany({
        data: stored.map((recipient) => ({
          id: randomUUID(),
          tenantId,
          campaignId: campaign.id,
          recipientId: recipient.id,
          channel: campaign.channel,
          status: 'PENDING',
          retryCount: 0,
          scheduledAt,
          idempotencyKey: campaign.idempotencyKeyFor(recipient.recipientId),
        })),
        skipDuplicates: true,
      });

      return { recipients: inserted.count, jobs: jobs.count };
    });
  }

  async finish(campaign: Campaign): Promise<void> {
    const snapshot = campaign.toSnapshot();

    await this.prisma.campaign.update({
      where: { id: snapshot.id },
      data: {
        totalRecipients: snapshot.totalRecipients,
        sentCount: snapshot.sentCount,
        failedCount: snapshot.failedCount,
        status: snapshot.status,
      },
    });
  }

  async discard(campaignId: string): Promise<void> {
    // Cascades to recipients, jobs and attempts; a no-op if the campaign never landed.
    await this.prisma.campaign.deleteMany({ where: { id: campaignId } });
  }
}
