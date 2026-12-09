import { DomainValidationError } from './errors.js';

/**
 * An IANA time zone (`Asia/Kuala_Lumpur`), validated by asking the platform's own formatter.
 * Quiet hours (FR-26) are measured in the recipient's zone, so a zone the runtime cannot
 * resolve must be refused at upload rather than guessed at send time.
 */
export class Timezone {
  private constructor(readonly value: string) {}

  static create(value: string): Timezone {
    const trimmed = value.trim();

    if (!isTimezone(trimmed)) {
      throw new DomainValidationError(
        'timezone',
        'must be an IANA time zone such as Asia/Kuala_Lumpur',
      );
    }

    return new Timezone(trimmed);
  }
}

export function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
