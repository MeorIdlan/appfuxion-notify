import { useCallback, useEffect, useState } from 'react';

export type ServiceHealth =
  | { status: 'loading' }
  | { status: 'ok'; uptimeSeconds: number }
  | { status: 'error'; message: string };

type HealthPayload = {
  status?: string;
  uptimeSeconds?: number;
};

export function useServiceHealth(): { health: ServiceHealth; refresh: () => void } {
  const [health, setHealth] = useState<ServiceHealth>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setHealth({ status: 'loading' });

    fetch('/api/health', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`API responded ${response.status}`);
        }
        const payload = (await response.json()) as HealthPayload;
        if (payload.status !== 'ok') {
          throw new Error('API reported an unhealthy state');
        }
        setHealth({ status: 'ok', uptimeSeconds: payload.uptimeSeconds ?? 0 });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        setHealth({
          status: 'error',
          message: error instanceof Error ? error.message : 'Unknown error',
        });
      });

    return () => controller.abort();
  }, [attempt]);

  const refresh = useCallback(() => setAttempt((current) => current + 1), []);

  return { health, refresh };
}
