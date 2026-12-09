import { useQuery } from '@tanstack/react-query';

import { ApiError } from '@/lib/api';

export type ServiceHealth =
  | { status: 'loading' }
  | { status: 'ok'; uptimeSeconds: number }
  | { status: 'error'; message: string };

interface HealthPayload {
  status?: string;
  uptimeSeconds?: number;
}

export const HEALTH_REFETCH_MS = 30_000;

/**
 * The API's own liveness check. It goes through the same cache as every other read, so the
 * overview has one state owner rather than a hand-rolled loading flag beside React Query.
 */
export function useServiceHealth(): { health: ServiceHealth; refresh: () => void } {
  const query = useQuery({
    queryKey: ['health'],
    refetchInterval: HEALTH_REFETCH_MS,
    retry: 0,
    queryFn: async ({ signal }) => {
      const response = await fetch('/api/health', { signal });

      if (!response.ok) {
        throw new ApiError(response.status, `the API answered ${String(response.status)}`);
      }

      const payload = (await response.json()) as HealthPayload;

      if (payload.status !== 'ok') {
        throw new ApiError(response.status, 'the API reported an unhealthy state');
      }

      return { uptimeSeconds: payload.uptimeSeconds ?? 0 };
    },
  });

  const health: ServiceHealth = query.isPending
    ? { status: 'loading' }
    : query.isError
      ? {
          status: 'error',
          message: query.error instanceof Error ? query.error.message : 'Unknown error',
        }
      : { status: 'ok', uptimeSeconds: query.data.uptimeSeconds };

  return {
    health,
    refresh: () => {
      void query.refetch();
    },
  };
}
