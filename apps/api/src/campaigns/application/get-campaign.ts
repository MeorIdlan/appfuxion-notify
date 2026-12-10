import { Inject, Injectable } from '@nestjs/common';

import { DELIVERY_CONFIG, type DeliveryConfig } from '../../delivery/delivery.config.js';
import { DomainValidationError } from '../../shared/domain/errors.js';
import { TenantId } from '../../shared/domain/tenant-id.js';
import { effectiveCapacityPerMinute, type FinishCapacity } from './campaign-eta.js';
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
 *
 * The finish estimate (FR-31) is part of this read model because it is a statement the
 * platform can make at read time: remaining work over the capacity it is allowed to spend.
 */
@Injectable()
export class GetCampaign {
  constructor(
    private readonly campaigns: CampaignRepository,
    @Inject(DELIVERY_CONFIG) private readonly config: DeliveryConfig,
  ) {}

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
      metrics: summariseMetrics(
        measurement.campaign.totalRecipients,
        measurement,
        capacityFor(measurement.campaign.scheduleTime, this.config),
      ),
    };
  }
}

/**
 * A scheduled campaign has not started, so its estimate begins at the schedule; a campaign
 * already due begins now. Either way the rate is the platform's ceiling for the channel, not
 * this campaign's observed throughput - the observed rate is what the estimate predicts.
 */
function capacityFor(scheduleTime: Date | null, config: DeliveryConfig): FinishCapacity {
  const now = new Date();
  const startsAt =
    scheduleTime !== null && scheduleTime.getTime() > now.getTime() ? scheduleTime : now;

  return {
    perMinute: effectiveCapacityPerMinute(
      config.rateLimitPerMinute - config.rateLimitBurst,
      config.accountsPerChannel,
    ),
    startsAt,
  };
}
