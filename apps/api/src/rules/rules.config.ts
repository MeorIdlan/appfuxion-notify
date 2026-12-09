export const RULES_CONFIG = 'RULES_CONFIG';

/** Settings the rule engine needs beyond the domain: where dedup keeps its keys. */
export interface RulesConfig {
  redisUrl: string;
  /** How long an exact message stays deduplicated (FR-29 says five minutes). */
  dedupWindowMs: number;
}

const DEFAULTS = {
  redisUrl: 'redis://localhost:6379',
  dedupWindowMs: 5 * 60_000,
} as const;

export function rulesConfig(env: NodeJS.ProcessEnv = process.env): RulesConfig {
  return {
    redisUrl: env.REDIS_URL?.trim() || DEFAULTS.redisUrl,
    dedupWindowMs: readInteger(env.RULES_DEDUP_WINDOW_MS, DEFAULTS.dedupWindowMs),
  };
}

function readInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);

  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
