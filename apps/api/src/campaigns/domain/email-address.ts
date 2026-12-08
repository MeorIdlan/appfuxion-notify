import { DomainValidationError } from './errors.js';

const LOCAL_AND_DOMAIN = /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/;
const MAX_LENGTH = 254;

/**
 * A deliverable email address. Validation is deliberately pragmatic: one `@`, no
 * whitespace, a dotted domain. Anything stricter rejects addresses that do deliver.
 */
export class EmailAddress {
  private constructor(readonly value: string) {}

  static create(value: string): EmailAddress {
    const normalised = value.trim().toLowerCase();

    if (
      normalised.length === 0 ||
      normalised.length > MAX_LENGTH ||
      !LOCAL_AND_DOMAIN.test(normalised)
    ) {
      throw new DomainValidationError('email', 'must be a valid email address');
    }

    return new EmailAddress(normalised);
  }

  /** Log-safe form (FR-27): the local part is reduced to its first character. */
  masked(): string {
    const at = this.value.indexOf('@');
    return `${this.value.slice(0, 1)}***${this.value.slice(at)}`;
  }

  toString(): string {
    return this.value;
  }
}
