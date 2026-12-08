import type { Campaign } from '../domain/campaign.js';
import type { RecipientRow } from '../domain/recipient-row.js';
import type { TenantId } from '../domain/tenant-id.js';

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
  abstract appendBatch(campaign: Campaign, rows: RecipientRow[]): Promise<BatchWriteResult>;
  abstract finish(campaign: Campaign): Promise<void>;
  abstract discard(campaignId: string): Promise<void>;
}

/** Resolves the tenant a request acts for (the interim seam for the OIDC claim). */
export abstract class TenantDirectory {
  abstract findByIdentifier(identifier: string): Promise<TenantId | null>;
}
