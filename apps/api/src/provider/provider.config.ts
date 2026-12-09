export const PROVIDER_CONFIG = 'PROVIDER_CONFIG';

/**
 * How the simulated provider behaves (FR-11). The defaults are the assessment's numbers:
 * 50-200 ms of latency, a 15-25% failure rate, and the provider's own 100 requests/min
 * ceiling per channel. Tests set failureRate 0, latency 0 and a tiny limit.
 */
export interface ProviderConfig {
  latencyMinMs: number;
  latencyMaxMs: number;
  /** 0..1: the share of calls that fail with a 503, the way a real provider degrades. */
  failureRate: number;
  /** The provider's own quota; exceeding it is a 429 with Retry-After. */
  rateLimitPerMinute: number;
}

const DEFAULTS = {
  latencyMinMs: 50,
  latencyMaxMs: 200,
  failureRate: 0.2,
  rateLimitPerMinute: 100,
} as const;

export function providerConfig(env: NodeJS.ProcessEnv = process.env): ProviderConfig {
  const latencyMinMs = readInteger(env.PROVIDER_LATENCY_MIN_MS, DEFAULTS.latencyMinMs);
  const latencyMaxMs = readInteger(env.PROVIDER_LATENCY_MAX_MS, DEFAULTS.latencyMaxMs);

  return {
    latencyMinMs: Math.min(latencyMinMs, latencyMaxMs),
    latencyMaxMs: Math.max(latencyMinMs, latencyMaxMs),
    failureRate: readRate(env.PROVIDER_FAILURE_RATE, DEFAULTS.failureRate),
    rateLimitPerMinute: readInteger(
      env.PROVIDER_RATE_LIMIT_PER_MINUTE,
      DEFAULTS.rateLimitPerMinute,
    ),
  };
}

function readInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);

  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function readRate(value: string | undefined, fallback: number): number {
  const parsed = Number(value);

  if (value === undefined || value.trim() === '' || Number.isNaN(parsed)) {
    return fallback;
  }

  return Math.min(Math.max(parsed, 0), 1);
}
