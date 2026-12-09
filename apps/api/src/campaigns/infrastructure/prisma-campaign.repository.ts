import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { CampaignStatus, NotificationStatus } from '@appfuxion/shared';

import { PrismaService } from '../../database/prisma.service.js';
import type { CampaignMeasurement } from '../application/campaign-metrics.js';
import { Campaign, type CampaignSnapshot } from '../domain/campaign.js';
import type { RecipientRow } from '../domain/recipient-row.js';
import type { TenantId } from '../../shared/domain/tenant-id.js';
import type { CampaignPageQuery, CampaignPageResult } from '../application/campaign-page.js';
import {
  CampaignRepository,
  type BatchWriteResult,
  type RequeueOutcome,
} from '../application/ports.js';
import { appendEvents } from '../../shared/infrastructure/outbox-writer.js';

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

    // The row and its CampaignCreated event share one commit: a campaign the API reported
    // as accepted always has its event, and a rolled-back campaign has none.
    await this.prisma.$transaction(async (tx) => {
      await tx.campaign.create({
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

      await appendEvents(tx, campaign.pullEvents());
    });
  }

  async appendBatch(
    campaign: Campaign,
    rows: RecipientRow[],
    correlationId: string | null = null,
  ): Promise<BatchWriteResult> {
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
          correlationId,
          idempotencyKey: campaign.idempotencyKeyFor(recipient.recipientId),
        })),
        skipDuplicates: true,
      });

      return { recipients: inserted.count, jobs: jobs.count };
    });
  }

  async finish(campaign: Campaign): Promise<void> {
    const snapshot = campaign.toSnapshot();

    await this.prisma.$transaction(async (tx) => {
      await tx.campaign.update({
        where: { id: snapshot.id },
        data: {
          totalRecipients: snapshot.totalRecipients,
          sentCount: snapshot.sentCount,
          failedCount: snapshot.failedCount,
          status: snapshot.status,
        },
      });

      await appendEvents(tx, campaign.pullEvents());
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

  async findDetails(tenantId: TenantId, campaignId: string): Promise<CampaignMeasurement | null> {
    const since = new Date(Date.now() - 60_000);

    return this.prisma.$transaction(async (tx) => {
      const campaign = await tx.campaign.findFirst({
        where: { id: campaignId, tenantId: tenantId.value },
      });

      if (campaign === null) {
        return null;
      }

      const grouped = await tx.notificationJob.groupBy({
        by: ['status'],
        where: { campaignId, tenantId: tenantId.value },
        _count: { _all: true },
      });

      const statusCounts: Partial<Record<NotificationStatus, number>> = {};
      for (const group of grouped) {
        statusCounts[group.status] = group._count._all;
      }

      const throughputPerMinute = await tx.deliveryAttempt.count({
        where: {
          tenantId: tenantId.value,
          status: 'SUCCESS',
          createdAt: { gte: since },
          job: { campaignId },
        },
      });

      // FR-5's retry queue is the work waiting on a scheduled retry (FR-14): PENDING with
      // at least one attempt behind it. FAILED jobs are past their budget, not waiting.
      const retryQueueSize = await tx.notificationJob.count({
        where: {
          tenantId: tenantId.value,
          campaignId,
          status: 'PENDING',
          retryCount: { gt: 0 },
        },
      });

      // Failure reasons live in the attempt's JSON response, which Prisma cannot group by.
      const failures = await tx.$queryRaw<{ reason: string; count: bigint }[]>`
        SELECT COALESCE(response->>'reason', response->>'error', 'unknown') AS reason,
               COUNT(*) AS count
        FROM delivery_attempts
        WHERE "tenantId" = ${tenantId.value}::uuid
          AND status = 'FAILURE'
          AND "jobId" IN (
            SELECT id FROM notification_jobs
            WHERE "campaignId" = ${campaignId}::uuid AND "tenantId" = ${tenantId.value}::uuid
          )
        GROUP BY 1
        ORDER BY count DESC
        LIMIT 10
      `;

      return {
        campaign: toSnapshot(campaign),
        statusCounts,
        throughputPerMinute,
        retryQueueSize,
        failures: failures.map((failure) => ({
          reason: failure.reason,
          count: Number(failure.count),
        })),
      };
    });
  }

  /**
   * Puts a campaign's failed jobs back in the queue (FR-10, FR-14). The idempotency key
   * is untouched, so the same message cannot be sent twice; only the retry budget and the
   * schedule are reset. The aggregate decides the status change and raises the event.
   */
  async requeueFailures(
    tenantId: TenantId,
    campaignId: string,
    now: Date,
  ): Promise<RequeueOutcome | null> {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.campaign.findFirst({
        where: { id: campaignId, tenantId: tenantId.value },
      });

      if (row === null) {
        return null;
      }

      const requeued = await tx.notificationJob.updateMany({
        where: { campaignId, tenantId: tenantId.value, status: 'FAILED' },
        data: { status: 'PENDING', retryCount: 0, scheduledAt: now, enqueuedAt: null },
      });

      const campaign = Campaign.rehydrate(toSnapshot(row));
      campaign.requestRetry(requeued.count, now);

      await tx.campaign.update({
        where: { id: campaign.id },
        data: { status: campaign.currentStatus },
      });
      await appendEvents(tx, campaign.pullEvents());

      return { requeued: requeued.count, status: campaign.currentStatus };
    });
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
