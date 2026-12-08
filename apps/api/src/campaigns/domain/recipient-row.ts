import type { Channel } from '@appfuxion/shared';

import { EmailAddress } from '../../shared/domain/email-address.js';
import { DomainValidationError } from '../../shared/domain/errors.js';
import { PhoneNumber } from '../../shared/domain/phone-number.js';

const MAX_RECIPIENT_ID = 128;

export interface RawRecipient {
  recipientId: string | null | undefined;
  email: string | null | undefined;
  phone: string | null | undefined;
}

/**
 * One row of the uploaded CSV, validated for the channel it will be delivered on.
 * The channel decides which contact is mandatory: email for EMAIL, phone for SMS,
 * and for PUSH the tenant's own recipient id is the address.
 */
export class RecipientRow {
  private constructor(
    readonly recipientId: string,
    readonly email: EmailAddress | null,
    readonly phone: PhoneNumber | null,
  ) {}

  static create(raw: RawRecipient, channel: Channel): RecipientRow {
    const recipientId = (raw.recipientId ?? '').trim();

    if (recipientId.length === 0) {
      throw new DomainValidationError('recipientId', 'is required');
    }

    if (recipientId.length > MAX_RECIPIENT_ID) {
      throw new DomainValidationError(
        'recipientId',
        `must be at most ${MAX_RECIPIENT_ID} characters`,
      );
    }

    const email = blankToNull(raw.email);
    const phone = blankToNull(raw.phone);

    if (channel === 'EMAIL' && email === null) {
      throw new DomainValidationError('email', 'is required for an EMAIL campaign');
    }

    if (channel === 'SMS' && phone === null) {
      throw new DomainValidationError('phone', 'is required for an SMS campaign');
    }

    return new RecipientRow(
      recipientId,
      email === null ? null : EmailAddress.create(email),
      phone === null ? null : PhoneNumber.create(phone),
    );
  }
}

function blankToNull(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim();
  return trimmed.length === 0 ? null : trimmed;
}
