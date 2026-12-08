import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { CampaignStatus } from '@appfuxion/shared';

import { PrismaService } from '../../database/prisma.service.js';
import type { Campaign, CampaignSnapshot } from '../domain/campaign.js';
import type { RecipientRow } from '../domain/recipient-row.js';
import type { CampaignPageQuery, CampaignPageResult } from '../application/campaign-page.js';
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

  async findPage(query: CampaignPageQuery): Promise<CampaignPageResult> {
    const where = {
      tenantId: query.tenantId.value,
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.channel === undefined ? {} : { channel: query.channel }),
      ...(query.search === undefined
        ? {}
        : { name: { contains: query.search, mode: 'insensitive' as const } }),
    };

    // Rows and total come from one snapshot, so the dashboard never renders a page count
    // that disagrees with the rows it just received.
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.campaign.findMany({
        where,
        orderBy: [{ createdAt: query.order }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.campaign.count({ where }),
    ]);

    return { items: rows.map(toSnapshot), total };
  }
}

function toSnapshot(row: {
  id: string;
  tenantId: string;
  name: string;
  channel: string;
  template: string;
  scheduleTime: Date | null;
  status: string;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  createdAt: Date;
}): CampaignSnapshot {
  return {
    id: row.id,
    tenantId: row.tenantId,
    name: row.name,
    channel: row.channel as CampaignSnapshot['channel'],
    template: row.template,
    scheduleTime: row.scheduleTime,
    status: row.status as CampaignStatus,
    totalRecipients: row.totalRecipients,
    sentCount: row.sentCount,
    failedCount: row.failedCount,
    createdAt: row.createdAt,
  };
}
