export interface RateDecision {
  allowed: boolean;
  /** Seconds until the current window ends; 0 when the call is allowed. */
  retryAfterSeconds: number;
}

/**
 * The provider's own rate limit (FR-11): a fixed window per channel, which is how quota
 * APIs generally behave. It is deliberately separate from the platform's token bucket
 * (FR-16) - this is the wall the platform must stay behind, not the mechanism it uses.
 */
export class FixedWindowRateLimiter {
  private windowStartMs = -1;
  private used = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
  ) {}

  check(now: Date): RateDecision {
    const nowMs = now.getTime();

    if (this.windowStartMs < 0 || nowMs - this.windowStartMs >= this.windowMs) {
      this.windowStartMs = nowMs;
      this.used = 0;
    }

    if (this.used < this.limit) {
      this.used += 1;
      return { allowed: true, retryAfterSeconds: 0 };
    }

    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((this.windowStartMs + this.windowMs - nowMs) / 1000),
      ),
    };
  }
}
