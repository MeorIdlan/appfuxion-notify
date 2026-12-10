export interface CircuitBreakerOptions {
  /** Consecutive retryable failures that open the circuit. */
  failureThreshold: number;
  /** How long the circuit stays open before one probe is allowed through. */
  openMs: number;
}

interface ChannelState {
  failures: number;
  openedAt: number | null;
  probeInFlight: boolean;
}

/**
 * One circuit per channel (FR-22, system design 4.2). Failures are counted in-process, the
 * way Resilience4j does it: with N worker processes each opens its own circuit, so the
 * provider sees at most N x threshold failures before every worker stops calling. A shared
 * circuit would need Redis and buys little at this scale - the point is to stop hammering a
 * failing provider, and a process that has stopped calling is already doing that.
 *
 * Only retryable outcomes count. A 422 means the provider is healthy and the message is not,
 * and opening the circuit for that would take the channel down for one bad address.
 */
export class ChannelCircuitBreaker {
  private readonly channels = new Map<string, ChannelState>();

  constructor(
    private readonly options: CircuitBreakerOptions,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** True when a call may be attempted; the first call after the open window is the probe. */
  allow(channel: string): boolean {
    const state = this.stateFor(channel);

    if (state.openedAt === null) {
      return true;
    }

    if (this.now() - state.openedAt < this.options.openMs) {
      return false;
    }

    if (state.probeInFlight) {
      return false;
    }

    state.probeInFlight = true;
    return true;
  }

  recordSuccess(channel: string): void {
    this.channels.set(channel, { failures: 0, openedAt: null, probeInFlight: false });
  }

  recordFailure(channel: string, retryable = true): void {
    const state = this.stateFor(channel);

    if (!retryable) {
      // A non-retryable refusal is the provider answering normally (a 422, not an outage). If
      // this was the probe, that answer proves the provider is healthy, so close the circuit.
      // Either way the probe is no longer in flight, or the circuit would stay open until the
      // process restarts.
      if (state.probeInFlight && state.openedAt !== null) {
        state.failures = 0;
        state.openedAt = null;
      }
      state.probeInFlight = false;
      return;
    }

    state.failures += 1;
    state.probeInFlight = false;

    if (state.openedAt !== null || state.failures >= this.options.failureThreshold) {
      // Either the probe failed (reopen for another window) or the threshold was reached.
      state.openedAt = this.now();
    }
  }

  /** Frees a probe that was granted but never used, e.g. the job was already claimed. */
  releaseProbe(channel: string): void {
    const state = this.stateFor(channel);
    state.probeInFlight = false;
  }

  isOpen(channel: string): boolean {
    const state = this.stateFor(channel);

    return state.openedAt !== null && this.now() - state.openedAt < this.options.openMs;
  }

  get openMs(): number {
    return this.options.openMs;
  }

  private stateFor(channel: string): ChannelState {
    let state = this.channels.get(channel);

    if (state === undefined) {
      state = { failures: 0, openedAt: null, probeInFlight: false };
      this.channels.set(channel, state);
    }

    return state;
  }
}
