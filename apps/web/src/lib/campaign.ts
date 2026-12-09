import type { CampaignStatus, Channel } from '@appfuxion/shared';

/** The API's own snapshot, as it arrives over JSON: dates are ISO strings. */
export interface Campaign {
  id: string;
  tenantId: string;
  name: string;
  channel: Channel;
  template: string;
  scheduleTime: string | null;
  transactional: boolean;
  status: CampaignStatus;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  createdAt: string;
}

export interface CampaignPage {
  data: Campaign[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}
