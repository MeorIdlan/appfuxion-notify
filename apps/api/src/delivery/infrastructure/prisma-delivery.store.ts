import { Inject, Injectable } from '@nestjs/common';
import { CHANNELS, type Channel } from '@appfuxion/shared';

import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../database/prisma.service.js';
import { shardsForInstance } from '../../shared/domain/shard.js';
import { TenantId } from '../../shared/domain/tenant-id.js';
import { appendEvents } from '../../shared/infrastructure/outbox-writer.js';
import { Notification } from '../domain/notification.js';
import { DELIVERY_CONFIG, type DeliveryConfig } from '../delivery.config.js';
import {
  DeliveryStore,
  type ClaimedDelivery,
  type ProviderResult,
  type QueuedDelivery,
  type ProviderError,
} from '../application/ports.js';

interface LeasedRow {
  id: string;
  tenantId: string;
  campaignId: string;
  channel: Channel;
  retryCount: number;
  correlationId: string | null;
}

/**
 * Postgres as the delivery system of record (FR-19). The feeder leases with one statement
 * that skips rows another feeder is working on, and the worker claims with a conditional
 * update, so neither needs a distributed lock to be safe.
 *
 * The lease is also the partition (FR-32): a process leases only the shards it was assigned, so
 * feed capacity scales by starting more processes instead of contending over one order.
 */
@Injectable()
export class PrismaDeliveryStore extends DeliveryStore {
  private readonly shardFilter: Prisma.Sql;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig,
  ) {
    super();

    // One instance keeps the statement it always ran: no predicate, no plan change.
    this.shardFilter =
      config.feedInstances === 1
        ? Prisma.empty
        : Prisma.sql`AND shard IN (${Prisma.join(
            shardsForInstance(config.feedInstance, config.feedInstances),
          )})`;
  }

  override async leaseDueJobs(
    limit: number,
    now: Date,
    channels?: readonly Channel[],
  ): Promise<QueuedDelivery[]> {
    const staleBefore = new Date(now.getTime() - this.config.leaseMs);

    // Only the channels the feeder is open for: leasing a paused channel's work just to release it
    // would let its backlog - the oldest due rows - sit at the head of every batch.
    const channelFilter =
      channels === undefined || channels.length === CHANNELS.length
        ? Prisma.empty
        : Prisma.sql`AND channel::text IN (${Prisma.join(channels)})`;

    const rows = await this.prisma.$queryRaw<LeasedRow[]>`
      UPDATE notification_jobs AS job
      SET "enqueuedAt" = ${now}, "updatedAt" = now()
      WHERE job.id IN (
        SELECT id FROM notification_jobs
        WHERE status IN ('PENDING', 'DELAYED')
          AND "scheduledAt" <= ${now}
          AND ("enqueuedAt" IS NULL OR "enqueuedAt" < ${staleBefore})
          AND EXISTS (
            SELECT 1 FROM campaigns AS c
            WHERE c.id = notification_jobs."campaignId" AND c."ingestedAt" IS NOT NULL
          )
          ${this.shardFilter}
          ${channelFilter}
        ORDER BY "scheduledAt", id
        LIMIT ${limit}::int
        FOR UPDATE SKIP LOCKED
      )
      RETURNING job.id, job."tenantId", job."campaignId", job.channel, job."retryCount", job."correlationId"
    `;

    return rows.map((row) => ({
      jobId: row.id,
      tenantId: row.tenantId,
      campaignId: row.campaignId,
      channel: row.channel,
      retryCount: row.retryCount,
      correlationId: row.correlationId,
    }));
  }

  override async recoverStalled(now: Date, processingTimeoutMs: number): Promise<number> {
    const staleBefore = new Date(now.getTime() - processingTimeoutMs);

    return this.prisma.$executeRaw`
      UPDATE notification_jobs
      SET status = 'PENDING', "enqueuedAt" = NULL, "updatedAt" = now()
      WHERE status = 'PROCESSING' AND "updatedAt" < ${staleBefore}
    `;
  }

  override async releaseLease(jobIds: string[]): Promise<void> {
    if (jobIds.length === 0) {
      return;
    }

    await this.prisma.notificationJob.updateMany({
      where: { id: { in: jobIds } },
      data: { enqueuedAt: null },
    });
  }

  override async completeFinishedCampaigns(): Promise<number> {
    return this.prisma.$executeRaw`
      UPDATE campaigns AS campaign
      SET status = CASE
            WHEN campaign."sentCount" = 0 AND campaign."failedCount" > 0
              THEN 'FAILED'::"CampaignStatus"
            ELSE 'COMPLETED'::"CampaignStatus"
          END,
          "updatedAt" = now()
      WHERE campaign.status = 'RUNNING'
        AND NOT EXISTS (
          SELECT 1 FROM notification_jobs AS job
          WHERE job."campaignId" = campaign.id
            AND job.status IN ('PENDING', 'PROCESSING', 'DELAYED')
        )
    `;
  }

  override async claim(queued: QueuedDelivery): Promise<ClaimedDelivery | null> {
    return this.prisma.$transaction(async (tx) => {
      // The whole guarantee: only a PENDING (or deferred) row can become PROCESSING, once.
      const claimed = await tx.notificationJob.updateMany({
        where: {
          id: queued.jobId,
          tenantId: queued.tenantId,
          status: { in: ['PENDING', 'DELAYED'] },
        },
        data: { status: 'PROCESSING' },
      });

      if (claimed.count === 0) {
        return null;
      }

      const job = await tx.notificationJob.findUniqueOrThrow({
        where: { id: queued.jobId },
        include: {
          recipient: true,
          campaign: { select: { name: true, template: true, transactional: true } },
        },
      });

      // The attempt number is the job's lifetime sequence, not its retry count: a manual retry
      // resets `retryCount` to 0 while the old attempt rows stay, so numbering after the old
      // maximum keeps `attempt` unique without erasing the audit trail.
      const lastAttempt = await tx.deliveryAttempt.aggregate({
        where: { jobId: job.id },
        _max: { attempt: true },
      });
      const attempt = (lastAttempt._max.attempt ?? 0) + 1;

      return {
        notification: Notification.rehydrate(
          {
            id: job.id,
            tenantId: job.tenantId,
            campaignId: job.campaignId,
            recipientId: job.recipientId,
            channel: job.channel,
            status: job.status,
            retryCount: job.retryCount,
            scheduledAt: job.scheduledAt,
            idempotencyKey: job.idempotencyKey,
          },
          TenantId.create(job.tenantId),
        ),
        jobId: job.id,
        tenantId: job.tenantId,
        campaignId: job.campaignId,
        channel: job.channel,
        attempt,
        recipient: {
          recipientId: job.recipient.recipientId,
          email: job.recipient.email,
          phone: job.recipient.phone,
          timezone: job.recipient.timezone,
        },
        campaignName: job.campaign.name,
        template: job.campaign.template,
        transactional: job.campaign.transactional,
        correlationId: job.correlationId,
      };
    });
  }

  override async recordDeferred(claimed: ClaimedDelivery): Promise<void> {
    await this.recordRuleDecision(claimed);
  }

  /** One write path for every rule decision: status, schedule, event and campaign settle. */
  override async recordRuleDecision(claimed: ClaimedDelivery): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.notificationJob.update({
        where: { id: claimed.jobId },
        data: {
          status: claimed.notification.currentStatus,
          scheduledAt: claimed.notification.currentScheduledAt,
        },
      });

      await appendEvents(tx, claimed.notification.pullEvents());
      await settleCampaign(tx, claimed);
    });
  }

  override async recordSent(claimed: ClaimedDelivery, result: ProviderResult): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.notificationJob.update({
        where: { id: claimed.jobId },
        data: { status: 'SENT' },
      });

      await tx.deliveryAttempt.create({
        data: {
          tenantId: claimed.tenantId,
          jobId: claimed.jobId,
          attempt: claimed.attempt,
          provider: result.provider,
          status: 'SUCCESS',
          response: {
            messageId: result.messageId,
            acceptedAt: result.acceptedAt.toISOString(),
            duplicate: result.duplicate,
          },
        },
      });

      await appendEvents(tx, claimed.notification.pullEvents());
      await settleCampaign(tx, claimed);
    });
  }

  override async recordFailure(claimed: ClaimedDelivery, error: ProviderError): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.notificationJob.update({
        where: { id: claimed.jobId },
        data: {
          status: claimed.notification.currentStatus,
          retryCount: claimed.notification.currentRetryCount,
          scheduledAt: claimed.notification.currentScheduledAt,
        },
      });

      await tx.deliveryAttempt.create({
        data: {
          tenantId: claimed.tenantId,
          jobId: claimed.jobId,
          attempt: claimed.attempt,
          provider: error.provider,
          status: 'FAILURE',
          response: {
            reason: error.message,
            retryable: error.retryable,
          },
        },
      });

      await appendEvents(tx, claimed.notification.pullEvents());
      await settleCampaign(tx, claimed);
    });
  }
}

/**
 * Moves the campaign's read model with its jobs (FR-12). The counters are incremental
 * because a campaign is never aggregated over millions of jobs on read, and RUNNING is
 * set by the first outcome. Whether the campaign is *finished* is decided separately, by
 * `completeFinishedCampaigns`: a per-delivery check races between workers that commit
 * their own job while the others are still uncommitted, and the loser of that race would
 * leave the campaign RUNNING forever. A retryable failure counts nothing - the job is back
 * in PENDING and the campaign is not finished with it.
 */
async function settleCampaign(
  tx: Prisma.TransactionClient,
  claimed: ClaimedDelivery,
): Promise<void> {
  // Work started on this campaign whatever the outcome was: a message that will be retried
  // still means the campaign is running, not still waiting for its schedule.
  await tx.campaign.updateMany({
    where: { id: claimed.campaignId, status: 'SCHEDULED' },
    data: { status: 'RUNNING' },
  });

  const outcome = claimed.notification.currentStatus;

  if (outcome !== 'SENT' && outcome !== 'FAILED') {
    return;
  }

  await tx.campaign.update({
    where: { id: claimed.campaignId },
    data: outcome === 'SENT' ? { sentCount: { increment: 1 } } : { failedCount: { increment: 1 } },
  });
}
