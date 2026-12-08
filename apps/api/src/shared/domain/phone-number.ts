import { DomainValidationError } from './errors.js';

const SEPARATORS = /[\s\-().]/g;
const DIALABLE = /^\+?\d{8,15}$/;

/**
 * A phone number as uploaded: separators removed, `00` international prefix folded into
 * `+`, then checked for a length a provider would accept. The national form is kept as
 * digits, because the tenant's own numbering plan is not ours to reinterpret.
 */
export class PhoneNumber {
  private constructor(readonly value: string) {}

  static create(value: string): PhoneNumber {
    const stripped = value.replace(SEPARATORS, '');
    const normalised = stripped.startsWith('00') ? `+${stripped.slice(2)}` : stripped;

    if (!DIALABLE.test(normalised)) {
      throw new DomainValidationError('phone', 'must be a dialable phone number');
    }

    return new PhoneNumber(normalised);
  }

  /** Log-safe form (FR-27): the last two digits are all that is kept. */
  masked(): string {
    return `${'*'.repeat(Math.max(this.value.length - 2, 0))}${this.value.slice(-2)}`;
  }

  toString(): string {
    return this.value;
  }
}
