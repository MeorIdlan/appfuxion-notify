import { DomainValidationError } from './errors.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * The tenant a request acts for. It arrives resolved (see the request context), so this
 * object exists to make "a tenant id" impossible to confuse with any other string —
 * the assessment's own example of a value object (FR-20).
 */
export class TenantId {
  private constructor(readonly value: string) {}

  static create(value: string): TenantId {
    const trimmed = value.trim();

    if (!UUID.test(trimmed)) {
      throw new DomainValidationError('tenantId', 'must be a uuid');
    }

    return new TenantId(trimmed.toLowerCase());
  }

  equals(other: TenantId): boolean {
    return this.value === other.value;
  }

  toString(): string {
    return this.value;
  }
}
