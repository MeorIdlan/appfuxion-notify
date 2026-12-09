import type { Campaign } from '../domain/campaign.js';
import type { RecipientRow } from '../domain/recipient-row.js';
import type { TenantId } from '../../shared/domain/tenant-id.js';
import type { RuleDecision } from '../../rules/domain/rule.js';
import type { CampaignStatus } from '@appfuxion/shared';
import type { CampaignMeasurement } from './campaign-metrics.js';
import type { CampaignPageQuery, CampaignPageResult } from './campaign-page.js';

export interface BatchWriteResult {
  recipients: number;
  jobs: number;
}

/**
 * The campaign store, expressed in the domain's terms. Implementations scope every
 * write by the campaign's tenant; no method takes a tenant the caller could get wrong.
 */
export abstract class CampaignRepository {
  abstract create(campaign: Campaign): Promise<void>;
  abstract appendBatch(
    campaign: Campaign,
    rows: RecipientRow[],
    correlationId?: string | null,
    decisions?: readonly RuleDecision[],
  ): Promise<BatchWriteResult>;
  abstract finish(campaign: Campaign): Promise<void>;
  abstract discard(campaignId: string): Promise<void>;
  abstract findPage(query: CampaignPageQuery): Promise<CampaignPageResult>;
  abstract findDetails(tenantId: TenantId, campaignId: string): Promise<CampaignMeasurement | null>;

  /**
   * Jobs the tenant still owes: `PENDING`, `PROCESSING` and `DELAYED` (FR-33). The door uses it to
   * refuse a campaign the platform cannot promise to drain, and it is scoped by tenant so one
   * tenant's backlog never counts against another's.
   */
  abstract countInFlight(tenantId: TenantId): Promise<number>;

  abstract requeueFailures(
    tenantId: TenantId,
    campaignId: string,
    now: Date,
  ): Promise<RequeueOutcome | null>;
}

/** How many failed jobs went back to PENDING, and what the campaign's status became. */
export interface RequeueOutcome {
  requeued: number;
  status: CampaignStatus;
}
