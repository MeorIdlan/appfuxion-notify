import { Injectable } from '@nestjs/common';

import { DomainValidationError } from '../../shared/domain/errors.js';
import { TenantId } from '../../shared/domain/tenant-id.js';
import {
  summariseMetrics,
  type CampaignDetails,
  type CampaignMeasurement,
} from './campaign-metrics.js';
import { CampaignRepository } from './ports.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface GetCampaignQuery {
  tenantId: TenantId;
  campaignId: string;
}

/**
 * The campaign detail (FR-9). A campaign that does not exist and one that belongs to
 * another tenant are the same `null`, so the API cannot confirm an id it should not.
 */
@Injectable()
export class GetCampaign {
  constructor(private readonly campaigns: CampaignRepository) {}

  async execute(query: GetCampaignQuery): Promise<CampaignDetails | null> {
    const campaignId = query.campaignId.trim().toLowerCase();

    if (!UUID.test(campaignId)) {
      throw new DomainValidationError('id', 'must be a campaign uuid');
    }

    const measurement: CampaignMeasurement | null = await this.campaigns.findDetails(
      query.tenantId,
      campaignId,
    );

    if (measurement === null) {
      return null;
    }

    return {
      campaign: measurement.campaign,
      metrics: summariseMetrics(measurement.campaign.totalRecipients, measurement),
    };
  }
}
