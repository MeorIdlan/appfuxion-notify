import { QueryClient } from '@tanstack/react-query';

/**
 * The dashboard's server state. Queries are tenant-scoped, so switching tenant changes every
 * key: a cached page from another tenant is never shown. Live screens poll, so a short stale
 * time keeps a tab switch from refetching something fetched seconds ago.
 */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        staleTime: 5_000,
        refetchOnWindowFocus: false,
      },
      mutations: {
        retry: 0,
      },
    },
  });
}
