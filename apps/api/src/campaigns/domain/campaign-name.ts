import { DomainValidationError } from '../../shared/domain/errors.js';

const MAX_LENGTH = 120;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** A campaign's display name: trimmed, 1–120 printable characters. */
export class CampaignName {
  private constructor(readonly value: string) {}

  static create(value: string): CampaignName {
    const trimmed = value.trim();

    if (trimmed.length === 0) {
      throw new DomainValidationError('name', 'is required');
    }

    if (trimmed.length > MAX_LENGTH) {
      throw new DomainValidationError('name', `must be at most ${MAX_LENGTH} characters`);
    }

    if (CONTROL_CHARACTERS.test(trimmed)) {
      throw new DomainValidationError('name', 'must not contain control characters');
    }

    return new CampaignName(trimmed);
  }

  toString(): string {
    return this.value;
  }
}
