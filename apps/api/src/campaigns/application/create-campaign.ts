import { Inject, Injectable, Logger } from '@nestjs/common';

import { logEvent } from '../../observability/structured-log.js';
import { renderTemplate } from '../../shared/domain/render-template.js';
import { Campaign, type CampaignSnapshot } from '../domain/campaign.js';
import { DomainValidationError } from '../../shared/domain/errors.js';
import type { TenantId } from '../../shared/domain/tenant-id.js';
import { TenantDirectory } from '../../shared/application/tenant-directory.js';
import type { RecipientRow } from '../domain/recipient-row.js';
import type { CampaignRuleContext, NotificationRuleContext } from '../../rules/domain/contexts.js';
import { RuleEngine, type RuleDecision } from '../../rules/domain/rule.js';
import { CAMPAIGN_RULE_ENGINE, NOTIFICATION_RULE_ENGINE } from '../../rules/rules.module.js';
import {
  QuotaStore,
  remainingMessages,
  startOfMonth,
} from '../../rules/application/quota.store.js';
import { DELIVERY_CONFIG, type DeliveryConfig } from '../../delivery/delivery.config.js';
import { CsvRecipientParser, CsvValidationError } from '../infrastructure/csv-recipient-parser.js';
import { effectiveCapacityPerMinute } from './campaign-eta.js';
import { CampaignBacklogExceeded } from './campaign-backlog-exceeded.js';
import { CampaignQuotaExceeded } from './campaign-quota-exceeded.js';
import { CampaignRepository } from './ports.js';

export interface CampaignMetadata {
  name: string;
  channel: string;
  template: string;
  scheduleTime?: string | null;
  /** A transactional send ignores quiet hours (FR-26); 'true'/'false' from the upload. */
  transactional?: string | null;
}

export interface CreateCampaignCommand {
  tenantId: TenantId;
  metadata: CampaignMetadata;
  csv: AsyncIterable<string | Uint8Array>;
  correlationId: string;
}

/**
 * Creates a campaign from a streamed CSV (FR-7, FR-17).
 *
 * The campaign row goes in first so each batch of recipients and jobs can commit on its
 * own; any failure after that point deletes the campaign, so an upload is all-or-nothing
 * as a unit while the transaction stays short.
 */
@Injectable()
export class CreateCampaign {
  private readonly logger = new Logger(CreateCampaign.name);

  constructor(
    private readonly campaigns: CampaignRepository,
    private readonly parser: CsvRecipientParser,
    private readonly tenants: TenantDirectory,
    private readonly quotas: QuotaStore,
    @Inject(CAMPAIGN_RULE_ENGINE)
    private readonly campaignRules: RuleEngine<CampaignRuleContext>,
    @Inject(NOTIFICATION_RULE_ENGINE)
    private readonly notificationRules: RuleEngine<NotificationRuleContext>,
    @Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig,
  ) {}

  async execute(command: CreateCampaignCommand): Promise<CampaignSnapshot> {
    const startedAt = Date.now();
    const now = new Date();
    // FR-33: refuse work the platform cannot drain before anything is written. The check is on the
    // tenant's existing backlog, not on this file's size, which is unknown until it is parsed.
    await this.assertBacklogRoom(command.tenantId);
    // FR-26 measures quiet hours in the recipient's zone; a row without one inherits the
    // tenant's, resolved once per upload rather than one lookup per row.
    const timezone = await this.tenants.findTimezone(command.tenantId);
    // FR-28: the package is read once, and every batch is checked against it. A tenant with
    // nothing left is refused before the campaign row exists.
    const remaining = remainingMessages(
      await this.quotas.read(command.tenantId.value, startOfMonth(now)),
    );

    await this.assertWithinQuota(command.tenantId, null, 0, remaining, now);

    const campaign = Campaign.create({
      tenantId: command.tenantId,
      name: command.metadata.name,
      channel: command.metadata.channel,
      template: command.metadata.template,
      scheduleTime: parseScheduleTime(command.metadata.scheduleTime),
      transactional: parseTransactional(command.metadata.transactional),
      now,
    });

    await this.campaigns.create(campaign);

    try {
      let rows = 0;

      for await (const batch of this.parser.readBatches(command.csv, campaign.channel)) {
        const recipients = batch.map((row) => row.withDefaultTimezone(timezone ?? 'UTC'));
        rows += recipients.length;

        await this.assertWithinQuota(
          command.tenantId,
          campaign.id,
          campaign.totalRecipients + recipients.length,
          remaining,
          now,
        );

        // The same engine the worker runs, at the moment FR-25 needs it: before the job is
        // written, so an opted-out recipient is stored SKIPPED and can never be leased.
        const decisions = await this.notificationRules.evaluateMany(
          recipients.map((row) => this.contextFor(campaign, row)),
        );

        const written = await this.campaigns.appendBatch(
          campaign,
          recipients,
          command.correlationId,
          decisions,
        );
        campaign.recordAccepted(written.recipients);
        this.logDeclined(campaign, decisions);
      }

      if (rows === 0) {
        throw new CsvValidationError(1, 'file', 'must contain at least one recipient');
      }

      campaign.finishIngest();
      await this.campaigns.finish(campaign);

      logEvent(this.logger, 'campaign.ingest.completed', {
        tenantId: campaign.tenantId.value,
        campaignId: campaign.id,
        correlationId: command.correlationId,
        rows,
        recipients: campaign.totalRecipients,
        status: campaign.currentStatus,
        durationMs: Date.now() - startedAt,
      });

      return campaign.toSnapshot();
    } catch (error) {
      await this.campaigns.discard(campaign.id);

      logEvent(this.logger, 'campaign.ingest.failed', {
        tenantId: campaign.tenantId.value,
        campaignId: campaign.id,
        correlationId: command.correlationId,
        status: 'FAILED',
        reason: describe(error),
        durationMs: Date.now() - startedAt,
      });

      throw error;
    }
  }

  /**
   * The door (FR-33). Capacity is the same figure the finish estimate uses - the bucket rate times
   * the provider accounts behind the channel - so "the platform will not promise to drain this" and
   * "this campaign finishes at 14:00" can never disagree.
   */
  private async assertBacklogRoom(tenantId: TenantId): Promise<void> {
    const perMinute = effectiveCapacityPerMinute(
      this.config.rateLimitPerMinute - this.config.rateLimitBurst,
      this.config.accountsPerChannel,
    );
    const maxInFlight = Math.floor(perMinute * this.config.maxBacklogMinutes);
    const inFlight = await this.campaigns.countInFlight(tenantId);

    if (inFlight <= maxInFlight) {
      return;
    }

    logEvent(this.logger, 'campaign.ingest.refused', {
      tenantId: tenantId.value,
      status: 'REFUSED',
      reason: `backlog ${String(inFlight)} exceeds ${String(maxInFlight)}`,
    });

    throw new CampaignBacklogExceeded(inFlight, maxInFlight, perMinute);
  }

  private contextFor(campaign: Campaign, row: RecipientRow): NotificationRuleContext {
    return {
      tenantId: campaign.tenantId.value,
      campaignId: campaign.id,
      jobId: null,
      attempt: 1,
      channel: campaign.channel,
      recipient: {
        recipientId: row.recipientId,
        email: row.email?.value ?? null,
        phone: row.phone?.value ?? null,
        timezone: row.timezone ?? 'UTC',
      },
      template: campaign.template,
      body: renderTemplate(campaign.template, { recipientId: row.recipientId }),
      transactional: campaign.transactional,
      now: new Date(),
    };
  }

  /**
   * FR-28 at both moments it matters: before the row exists (so an exhausted tenant is
   * refused without a campaign) and before each batch is written (so a stream cannot grow
   * past the package mid-upload).
   */
  private async assertWithinQuota(
    tenantId: TenantId,
    campaignId: string | null,
    requestedMessages: number,
    remaining: number,
    now: Date,
  ): Promise<void> {
    const decision = await this.campaignRules.evaluate({
      tenantId: tenantId.value,
      campaignId,
      requestedMessages,
      remainingMessages: remaining,
      now,
    });

    if (decision.action === 'REJECT') {
      throw new CampaignQuotaExceeded(decision.reason);
    }
  }

  /** One line per batch that a rule touched, so an ingest is diagnosable without the DB. */ private logDeclined(
    campaign: Campaign,
    decisions: readonly RuleDecision[],
  ): void {
    const declined = decisions.filter((decision) => decision.action !== 'ALLOW');

    if (declined.length === 0) {
      return;
    }

    logEvent(this.logger, 'campaign.ingest.rules', {
      tenantId: campaign.tenantId.value,
      campaignId: campaign.id,
      status: campaign.currentStatus,
      skipped: declined.filter((decision) => decision.action === 'SKIP').length,
      discarded: declined.filter((decision) => decision.action === 'DISCARD').length,
      delayed: declined.filter((decision) => decision.action === 'DELAY').length,
      rules: [...new Set(declined.map((decision) => decision.rule))].join(','),
    });
  }
}

/**
 * The transactional flag is a policy switch: a typo must not silently turn "urgent" into
 * "wait until morning". Absent or explicit false is false; anything unknown is a 400.
 */
function parseTransactional(value: string | null | undefined): boolean {
  const normalised = (value ?? '').trim().toLowerCase();

  if (normalised === '' || normalised === 'false' || normalised === '0') {
    return false;
  }

  if (normalised === 'true' || normalised === '1') {
    return true;
  }

  throw new DomainValidationError('transactional', "must be 'true' or 'false'");
}

/** An absent or past schedule means "send as soon as the feeder sees it". */ function parseScheduleTime(
  value: string | null | undefined,
): Date | null {
  if (value === null || value === undefined || value.trim() === '') {
    return null;
  }

  const parsed = new Date(value);

  if (Number.isNaN(parsed.getTime())) {
    throw new DomainValidationError('scheduleTime', 'must be an ISO-8601 date-time');
  }

  return parsed.getTime() <= Date.now() ? null : parsed;
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
