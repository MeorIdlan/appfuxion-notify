import { randomUUID } from 'node:crypto';

import { DomainValidationError } from './errors.js';

const MAX_LENGTH = 128;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * The correlation id that ties a request to every log line and event it produces (FR-18).
 * A caller may supply one; when it does not, one is generated so a request is never
 * untraceable.
 */
export class CorrelationId {
  private constructor(readonly value: string) {}

  static create(value: string): CorrelationId {
    const trimmed = value.trim();

    if (trimmed.length === 0) {
      throw new DomainValidationError('correlationId', 'must not be empty');
    }

    if (trimmed.length > MAX_LENGTH) {
      throw new DomainValidationError('correlationId', `must be at most ${MAX_LENGTH} characters`);
    }

    if (CONTROL_CHARACTERS.test(trimmed)) {
      throw new DomainValidationError('correlationId', 'must not contain control characters');
    }

    return new CorrelationId(trimmed);
  }

  static generate(): CorrelationId {
    return new CorrelationId(randomUUID());
  }

  /** A value from a header, or a fresh one — never an error, because it is ours to supply. */
  static fromHeader(value: string | undefined): CorrelationId {
    const trimmed = value?.trim();

    return trimmed === undefined || trimmed.length === 0
      ? CorrelationId.generate()
      : CorrelationId.create(trimmed);
  }

  toString(): string {
    return this.value;
  }
}
