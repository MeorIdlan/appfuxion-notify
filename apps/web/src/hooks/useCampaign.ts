import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

import { apiRequest } from '@/lib/api';
import type { CampaignDetails, RetryFailuresResult } from '@/lib/campaign';
import { useTenant } from '@/lib/tenant';

export const CAMPAIGN_REFETCH_MS = 5_000;
/** How many observations the throughput chart keeps: four minutes of five-second samples. */
export const OBSERVATION_LIMIT = 48;

export function campaignQueryKey(tenantId: string, campaignId: string) {
  return ['campaign', tenantId, campaignId] as const;
}

export function useCampaign(campaignId: string) {
  const { tenantId } = useTenant();

  return useQuery({
    queryKey: campaignQueryKey(tenantId, campaignId),
    enabled: tenantId.length > 0 && campaignId.length > 0,
    refetchInterval: CAMPAIGN_REFETCH_MS,
    queryFn: ({ signal }) =>
      apiRequest<CampaignDetails>(`/campaigns/${encodeURIComponent(campaignId)}`, {
        tenantId,
        signal,
      }),
  });
}

export function useRetryFailures(campaignId: string) {
  const { tenantId } = useTenant();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () =>
      apiRequest<RetryFailuresResult>(
        `/campaigns/${encodeURIComponent(campaignId)}/retry-failures`,
        { tenantId, method: 'POST' },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: campaignQueryKey(tenantId, campaignId) });
    },
  });
}

export interface Observation {
  at: number;
  throughputPerMinute: number;
  deliveryRate: number;
}

/**
 * The API reports single values, not a series, so the only honest graph is the one this
 * screen observes: every successful refresh appends a sample, and the sample set belongs to
 * one campaign. It resets when the campaign changes, and it says so in the caption.
 */
export function useObservations(details: CampaignDetails | undefined, updatedAt: number) {
  const [observations, setObservations] = useState<Observation[]>([]);
  const campaignId = details?.campaign.id ?? '';
  const seen = useRef(campaignId);

  useEffect(() => {
    if (seen.current !== campaignId) {
      seen.current = campaignId;
      setObservations([]);
    }
  }, [campaignId]);

  useEffect(() => {
    if (details === undefined || updatedAt === 0) {
      return;
    }

    setObservations((current) => {
      const next = [
        ...current,
        {
          at: updatedAt,
          throughputPerMinute: details.metrics.throughputPerMinute,
          deliveryRate: details.metrics.deliveryRate,
        },
      ];

      return next.slice(-OBSERVATION_LIMIT);
    });
  }, [details, updatedAt]);

  return observations;
}
