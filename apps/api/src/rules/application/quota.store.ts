/**
 * The tenant's package, as the credit rule sees it (FR-28). Zero means "not configured":
 * a tenant with no limit and no credit balance is unlimited, which is the default the
 * schema has always had. A positive limit or balance is enforced.
 */
export interface TenantQuota {
  monthlyMessageLimit: number;
  remainingCredits: number;
  /** Non-suppressed, non-discarded jobs the tenant has created in the current period. */
  usedThisMonth: number;
}

export abstract class QuotaStore {
  /** Reads the tenant's package and its usage since `since`, in one snapshot. */
  abstract read(tenantId: string, since: Date): Promise<TenantQuota>;
}

/**
 * Messages this tenant may still create this period: the tighter of the monthly remainder
 * and the credit balance, and infinite when neither is configured.
 */
export function remainingMessages(quota: TenantQuota): number {
  const monthly =
    quota.monthlyMessageLimit > 0
      ? Math.max(quota.monthlyMessageLimit - quota.usedThisMonth, 0)
      : Number.POSITIVE_INFINITY;
  const credits = quota.remainingCredits > 0 ? quota.remainingCredits : Number.POSITIVE_INFINITY;

  return Math.min(monthly, credits);
}

/** The first instant of the calendar month, in UTC: the billing period FR-28 counts in. */
export function startOfMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}
