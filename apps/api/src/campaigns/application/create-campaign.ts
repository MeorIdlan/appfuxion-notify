import { Injectable, Logger } from '@nestjs/common';

import { logEvent } from '../../observability/structured-log.js';
import { Campaign, type CampaignSnapshot } from '../domain/campaign.js';
import { DomainValidationError } from '../../shared/domain/errors.js';
import type { TenantId } from '../../shared/domain/tenant-id.js';
import { CsvRecipientParser, CsvValidationError } from '../infrastructure/csv-recipient-parser.js';
import { CampaignRepository } from './ports.js';

export interface CampaignMetadata {
  name: string;
  channel: string;
  template: string;
  scheduleTime?: string | null;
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
  ) {}

  async execute(command: CreateCampaignCommand): Promise<CampaignSnapshot> {
    const startedAt = Date.now();
    const campaign = Campaign.create({
      tenantId: command.tenantId,
      name: command.metadata.name,
      channel: command.metadata.channel,
      template: command.metadata.template,
      scheduleTime: parseScheduleTime(command.metadata.scheduleTime),
    });

    await this.campaigns.create(campaign);

    try {
      let rows = 0;

      for await (const batch of this.parser.readBatches(command.csv, campaign.channel)) {
        rows += batch.length;
        const written = await this.campaigns.appendBatch(campaign, batch, command.correlationId);
        campaign.recordAccepted(written.recipients);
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
}

/** An absent or past schedule means "send as soon as the feeder sees it". */
function parseScheduleTime(value: string | null | undefined): Date | null {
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
