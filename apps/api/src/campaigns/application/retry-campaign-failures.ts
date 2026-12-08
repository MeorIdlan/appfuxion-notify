import { Injectable } from '@nestjs/common';

import { DomainValidationError } from '../../shared/domain/errors.js';
import type { TenantId } from '../../shared/domain/tenant-id.js';
import { CampaignRepository, type RequeueOutcome } from './ports.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface RetryCampaignFailuresResult extends RequeueOutcome {
  campaignId: string;
}

export interface RetryCampaignFailuresQuery {
  tenantId: TenantId;
  campaignId: string;
}

/**
 * Re-enqueues a campaign's failed deliveries (FR-10, FR-14). The jobs keep their
 * idempotency keys, so a replay is the same message and cannot be sent twice; only the
 * retry budget is restored.
 */
@Injectable()
export class RetryCampaignFailuresService {
  constructor(private readonly campaigns: CampaignRepository) {}

  async execute(query: RetryCampaignFailuresQuery): Promise<RetryCampaignFailuresResult | null> {
    const campaignId = query.campaignId.trim().toLowerCase();

    if (!UUID.test(campaignId)) {
      throw new DomainValidationError('id', 'must be a campaign uuid');
    }

    const outcome: RequeueOutcome | null = await this.campaigns.requeueFailures(
      query.tenantId,
      campaignId,
      new Date(),
    );

    return outcome === null ? null : { campaignId, ...outcome };
  }
}
