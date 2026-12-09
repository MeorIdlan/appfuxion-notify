import type { Channel } from '@appfuxion/shared';

/** One entry on a tenant's opt-out list (FR-25). */
export interface SuppressionEntry {
  id: string;
  channel: Channel;
  address: string;
  reason: string | null;
  createdAt: Date;
}

export interface SuppressionInput {
  channel: Channel;
  /** Already normalized: lower-cased email, dialable phone, or the push recipient id. */
  address: string;
  reason: string | null;
}

/**
 * The opt-out list, as the rule and the API see it. `suppressedAddresses` answers a whole
 * batch with one query, which is what keeps the pre-enqueue check affordable at 2M rows.
 */
export abstract class SuppressionStore {
  abstract suppressedAddresses(
    tenantId: string,
    channel: Channel,
    addresses: readonly string[],
  ): Promise<Set<string>>;

  abstract list(tenantId: string, channel?: Channel): Promise<SuppressionEntry[]>;

  /** Idempotent per (tenant, channel, address): a second opt-out updates the reason. */
  abstract add(tenantId: string, input: SuppressionInput): Promise<SuppressionEntry>;

  /** False when the entry does not exist for this tenant, never a cross-tenant delete. */
  abstract remove(tenantId: string, id: string): Promise<boolean>;
}
