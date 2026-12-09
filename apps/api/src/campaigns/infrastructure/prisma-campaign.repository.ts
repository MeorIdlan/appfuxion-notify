import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { CampaignStatus, NotificationStatus } from '@appfuxion/shared';

import { PrismaService } from '../../database/prisma.service.js';
import type { CampaignMeasurement } from '../application/campaign-metrics.js';
import { Campaign, type CampaignSnapshot } from '../domain/campaign.js';
import type { RecipientRow } from '../domain/recipient-row.js';
import { domainEvent, type DomainEvent } from '../../shared/domain/domain-event.js';
import { shardFor } from '../../shared/domain/shard.js';
import type { TenantId } from '../../shared/domain/tenant-id.js';
import type { RuleDecision } from '../../rules/domain/rule.js';
import type { CampaignPageQuery, CampaignPageResult } from '../application/campaign-page.js';
import {
  CampaignRepository,
  type BatchWriteResult,
  type RequeueOutcome,
} from '../application/ports.js';
import { appendEvents } from '../../shared/infrastructure/outbox-writer.js';
import { CampaignQuotaExceeded } from '../application/campaign-quota-exceeded.js';

/**
 * The `scheduledAt` a job is written with while its campaign is still being ingested. It is far
 * in the future so the feeder can never lease it, and `finish()` replaces it with the campaign's
 * real schedule once every row is validated and the credits are reserved. This is what keeps a
 * bad row or a credit failure late in the upload from deleting a campaign whose messages have
 * already gone out.
 */
const INGEST_HOLD = new Date('9999-12-31T23:59:59.999Z');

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
          transactional: snapshot.transactional,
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
    decisions: readonly RuleDecision[] = [],
  ): Promise<BatchWriteResult> {
    const tenantId = campaign.tenantId.value;
    const scheduledAt = campaign.scheduleTime ?? INGEST_HOLD;
    // The feed partition (FR-32). A campaign-affine shard is written with the job, not derived on
    // read: the lease filters on this column through an index, and a campaign cannot straddle
    // shards because every job of it is written here.
    const shard = shardFor(campaign.id);
    // The decisions are aligned with `rows`; the write is keyed by recipient id because the
    // store may already hold a recipient from an earlier batch of the same upload.
    const decisionByRecipient = new Map(
      rows.map((row, index) => [row.recipientId, decisions[index]] as const),
    );

    return this.prisma.$transaction(async (tx) => {
      const inserted = await tx.recipient.createMany({
        data: rows.map((row) => ({
          id: randomUUID(),
          tenantId,
          campaignId: campaign.id,
          recipientId: row.recipientId,
          email: row.email?.value ?? null,
          phone: row.phone?.value ?? null,
          timezone: row.timezone ?? 'UTC',
        })),
        skipDuplicates: true,
      });

      // Ids come back from the database so a recipient that already existed (a duplicate
      // in an earlier batch) is linked to exactly one job, under its original id.
      const stored = await tx.recipient.findMany({
        where: { campaignId: campaign.id, recipientId: { in: rows.map((row) => row.recipientId) } },
        select: { id: true, recipientId: true },
      });

      const planned = stored.map((recipient) => {
        const decision = decisionByRecipient.get(recipient.recipientId);
        const status = statusFor(decision);

        return {
          decision,
          job: {
            id: randomUUID(),
            tenantId,
            campaignId: campaign.id,
            recipientId: recipient.id,
            channel: campaign.channel,
            status,
            shard,
            retryCount: 0,
            scheduledAt: scheduledAtFor(decision, scheduledAt),
            correlationId,
            idempotencyKey: campaign.idempotencyKeyFor(recipient.recipientId),
          },
        };
      });

      const created = await tx.notificationJob.createMany({
        data: planned.map(({ job }) => job),
        skipDuplicates: true,
      });

      await appendEvents(tx, ruleEvents(planned, tenantId));

      return { recipients: inserted.count, jobs: created.count };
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

      // FR-28: the campaign has been paid for. Only messages that will actually be sent are
      // billable, and the conditional update makes the balance exact under concurrency: if
      // another upload drained the credits first, this one is refused and rolled back whole.
      const billable = await tx.notificationJob.count({
        where: {
          campaignId: snapshot.id,
          status: { notIn: ['SKIPPED', 'DISCARDED'] },
        },
      });
      const tenant = await tx.tenant.findUniqueOrThrow({
        where: { id: snapshot.tenantId },
        select: { remainingCredits: true },
      });

      if (tenant.remainingCredits > 0 && billable > 0) {
        const reserved = await tx.tenant.updateMany({
          where: { id: snapshot.tenantId, remainingCredits: { gte: billable } },
          data: { remainingCredits: { decrement: billable } },
        });

        if (reserved.count === 0) {
          throw new CampaignQuotaExceeded(
            'the tenant credit balance ran out while the campaign was being ingested',
          );
        }
      }

      // The upload is accepted: release the jobs that were held during ingest so the feeder can
      // lease them. A scheduled campaign's jobs already carry their schedule time, so this only
      // touches the held (immediate) ones, in the same commit as the credit reservation.
      await tx.notificationJob.updateMany({
        where: { campaignId: snapshot.id, scheduledAt: INGEST_HOLD },
        data: { scheduledAt: snapshot.scheduleTime ?? new Date() },
      });

      await appendEvents(tx, campaign.pullEvents());
    });
  }

  async discard(campaignId: string): Promise<void> {
    // Cascades to recipients, jobs and attempts; a no-op if the campaign never landed.
    await this.prisma.campaign.deleteMany({ where: { id: campaignId } });
  }

  async countInFlight(tenantId: TenantId): Promise<number> {
    // Served by (tenantId, status): three indexed counts, no table scan, one round trip.
    return this.prisma.notificationJob.count({
      where: {
        tenantId: tenantId.value,
        status: { in: ['PENDING', 'PROCESSING', 'DELAYED'] },
      },
    });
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

      const failed = await tx.notificationJob.findMany({
        where: { campaignId, tenantId: tenantId.value, status: 'FAILED' },
        select: { id: true },
      });
      const jobIds = failed.map((job) => job.id);

      let requeued = 0;

      if (jobIds.length > 0) {
        // A fresh retry restarts the attempt sequence at 1, so the old attempt rows must go
        // first: `attempt` is unique per job, and writing attempt 1 again would collide with
        // the first attempt of the original run and leave the job cycling on a constraint
        // violation instead of settling.
        await tx.deliveryAttempt.deleteMany({ where: { jobId: { in: jobIds } } });

        requeued = (
          await tx.notificationJob.updateMany({
            where: { id: { in: jobIds }, status: 'FAILED' },
            data: { status: 'PENDING', retryCount: 0, scheduledAt: now, enqueuedAt: null },
          })
        ).count;
      }

      const campaign = Campaign.rehydrate(toSnapshot(row));
      campaign.requestRetry(requeued, now);

      await tx.campaign.update({
        where: { id: campaign.id },
        data: {
          status: campaign.currentStatus,
          // The requeued jobs are leaving the failed count, or the dashboard keeps counting them
          // as failed after they are sent (or re-failed) on retry and the counters drift from
          // the recipients actually stored.
          failedCount: Math.max(0, row.failedCount - requeued),
        },
      });
      await appendEvents(tx, campaign.pullEvents());

      return { requeued, status: campaign.currentStatus };
    });
  }
}

/** The status a rule decision produces at enqueue; silence means PENDING (FR-25..FR-29). */
function statusFor(decision: RuleDecision | undefined): NotificationStatus {
  switch (decision?.action) {
    case undefined:
    case 'ALLOW':
      return 'PENDING';
    case 'SKIP':
      return 'SKIPPED';
    case 'DISCARD':
      return 'DISCARDED';
    case 'DELAY':
      return 'DELAYED';
    case 'REJECT':
      throw new Error('a campaign-level REJECT cannot decide one notification');
  }
}

/** A delayed job keeps its own moment; everything else keeps the campaign's schedule. */
function scheduledAtFor(decision: RuleDecision | undefined, scheduledAt: Date): Date {
  return decision?.action === 'DELAY' && decision.delayUntil !== undefined
    ? decision.delayUntil
    : scheduledAt;
}

/**
 * The event a refused message raises at enqueue (FR-25, FR-29). "The rule engine decided
 * not to send" is its own fact, stored in the same transaction as the job.
 */
function ruleEvents(
  planned: readonly {
    decision: RuleDecision | undefined;
    job: { id: string; status: NotificationStatus };
  }[],
  tenantId: string,
): DomainEvent[] {
  return planned.flatMap(({ decision, job }) => {
    if (decision === undefined || (job.status !== 'SKIPPED' && job.status !== 'DISCARDED')) {
      return [];
    }

    return [
      domainEvent({
        type: job.status === 'SKIPPED' ? 'NotificationSkipped' : 'NotificationDiscarded',
        tenantId,
        aggregateId: job.id,
        payload: { reason: decision.reason, rule: decision.rule, retryCount: 0 },
      }),
    ];
  });
}

function toSnapshot(row: {
  id: string;
  tenantId: string;
  name: string;
  channel: string;
  template: string;
  scheduleTime: Date | null;
  transactional: boolean;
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
    transactional: row.transactional,
    status: row.status as CampaignStatus,
    totalRecipients: row.totalRecipients,
    sentCount: row.sentCount,
    failedCount: row.failedCount,
    createdAt: row.createdAt,
  };
}
