import type { TenantId } from '../domain/tenant-id.js';

/**
 * Resolves the tenant a request or a rule acts for. It is a shared-kernel port because the
 * campaigns context, the rules context and their controllers all need the same answer; the
 * tenant is never read from input.
 */
export abstract class TenantDirectory {
  abstract findByIdentifier(identifier: string): Promise<TenantId | null>;
  /** The tenant's default zone, used for a recipient row that has none (FR-26). */
  abstract findTimezone(tenantId: TenantId): Promise<string | null>;
}
