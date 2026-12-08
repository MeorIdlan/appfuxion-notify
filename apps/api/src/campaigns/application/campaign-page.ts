import type { CampaignStatus, Channel } from '@appfuxion/shared';

import type { CampaignSnapshot } from '../domain/campaign.js';
import type { TenantId } from '../../shared/domain/tenant-id.js';

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export interface CampaignPageQuery {
  tenantId: TenantId;
  status?: CampaignStatus;
  channel?: Channel;
  search?: string;
  /** 1-based. */
  page: number;
  pageSize: number;
  order: 'asc' | 'desc';
}

export interface CampaignPage {
  data: CampaignSnapshot[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface CampaignPageResult {
  items: CampaignSnapshot[];
  total: number;
}
