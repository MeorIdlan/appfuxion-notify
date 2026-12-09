/**
 * The campaign is refused because the tenant's own backlog is already longer than the platform is
 * willing to promise (FR-33). A 2M campaign that would take two weeks to drain is a decision, so
 * the API states it: 429, with `Retry-After` telling the caller when the backlog falls back under
 * the bound.
 *
 * This is deliberately about the *backlog*, not the new campaign's size: the size is not known
 * until the file is read, and refusing an upload half-way through would be worse than a queue.
 */
export class CampaignBacklogExceeded extends Error {
  /** Seconds until the backlog drains to the bound, at the configured capacity. */
  readonly retryAfterSeconds: number;

  constructor(
    readonly inFlight: number,
    readonly maxInFlight: number,
    readonly perMinute: number,
  ) {
    super(
      `the tenant has ${inFlight.toLocaleString('en-US')} messages in flight; ` +
        `the platform accepts at most ${maxInFlight.toLocaleString('en-US')} ` +
        `(${perMinute.toLocaleString('en-US')}/min) before it refuses more work`,
    );
    this.name = 'CampaignBacklogExceeded';
    this.retryAfterSeconds = Math.max(
      1,
      Math.ceil(((inFlight - maxInFlight) / Math.max(perMinute, 1)) * 60),
    );
  }
}
