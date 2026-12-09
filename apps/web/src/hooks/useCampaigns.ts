import { useQuery } from '@tanstack/react-query';
import type { CampaignStatus, Channel } from '@appfuxion/shared';

import { apiRequest } from '@/lib/api';
import type { CampaignPage } from '@/lib/campaign';
import { useTenant } from '@/lib/tenant';

export const CAMPAIGNS_PAGE_SIZE = 20;
/** A running campaign's counters move every few seconds; the list shows them without a reload. */
export const CAMPAIGNS_REFETCH_MS = 5_000;

export interface CampaignListParams {
  search: string;
  channel: Channel | '';
  status: CampaignStatus | '';
  page: number;
  pageSize?: number;
}

export function campaignsQueryKey(tenantId: string, params: CampaignListParams) {
  return ['campaigns', tenantId, params] as const;
}

/**
 * One tenant's campaigns, newest first. Every filter and the page are part of the key, so a
 * filter change is a new query rather than a mutation of the one on screen, and switching
 * tenant can never show the previous tenant's cached page.
 */
export function useCampaigns(params: CampaignListParams) {
  const { tenantId } = useTenant();
  const pageSize = params.pageSize ?? CAMPAIGNS_PAGE_SIZE;

  return useQuery({
    queryKey: campaignsQueryKey(tenantId, { ...params, pageSize }),
    enabled: tenantId.length > 0,
    refetchInterval: CAMPAIGNS_REFETCH_MS,
    queryFn: ({ signal }) => {
      const search = new URLSearchParams({
        page: String(params.page),
        pageSize: String(pageSize),
        order: 'desc',
      });

      if (params.search.trim().length > 0) {
        search.set('search', params.search.trim());
      }

      if (params.channel !== '') {
        search.set('channel', params.channel);
      }

      if (params.status !== '') {
        search.set('status', params.status);
      }

      return apiRequest<CampaignPage>(`/campaigns?${search.toString()}`, { tenantId, signal });
    },
  });
}
