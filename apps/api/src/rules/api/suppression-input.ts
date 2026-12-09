import { BadRequestException } from '@nestjs/common';
import { isChannel, type Channel } from '@appfuxion/shared';

import { EmailAddress } from '../../shared/domain/email-address.js';
import { DomainValidationError } from '../../shared/domain/errors.js';
import { PhoneNumber } from '../../shared/domain/phone-number.js';
import type { SuppressionInput } from '../application/suppression.store.js';

const MAX_REASON_LENGTH = 200;
const MAX_PUSH_KEY_LENGTH = 128;

/**
 * The opt-out request. The address is normalized exactly as ingest normalizes the CSV row
 * (lower-cased email, dialable phone), so an opt-out and a later upload meet on the same key.
 */
export function parseSuppression(body: unknown): SuppressionInput {
  if (typeof body !== 'object' || body === null) {
    throw new BadRequestException('a JSON object is required');
  }

  const input = body as Record<string, unknown>;
  const channel = input.channel;

  if (typeof channel !== 'string' || !isChannel(channel)) {
    throw new BadRequestException('channel must be one of EMAIL, SMS, PUSH');
  }

  const rawAddress = typeof input.address === 'string' ? input.address.trim() : '';

  if (rawAddress.length === 0) {
    throw new BadRequestException('address is required');
  }

  const reason = input.reason;

  if (reason !== undefined && reason !== null && typeof reason !== 'string') {
    throw new BadRequestException('reason must be a string');
  }

  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';

  if (trimmedReason.length > MAX_REASON_LENGTH) {
    throw new BadRequestException(`reason must be at most ${MAX_REASON_LENGTH} characters`);
  }

  return {
    channel,
    address: normalizeAddress(channel, rawAddress),
    reason: trimmedReason.length === 0 ? null : trimmedReason,
  };
}

/** The optional `?channel=` filter; an unknown value is a client error, not an empty list. */
export function parseChannelFilter(value: unknown): Channel | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }

  if (typeof value !== 'string' || !isChannel(value)) {
    throw new BadRequestException('channel must be one of EMAIL, SMS, PUSH');
  }

  return value;
}

function normalizeAddress(channel: Channel, address: string): string {
  try {
    if (channel === 'EMAIL') {
      return EmailAddress.create(address).value;
    }

    if (channel === 'SMS') {
      return PhoneNumber.create(address).value;
    }

    if (address.length > MAX_PUSH_KEY_LENGTH) {
      throw new DomainValidationError(
        'address',
        `must be at most ${MAX_PUSH_KEY_LENGTH} characters for push`,
      );
    }

    return address;
  } catch (error) {
    if (error instanceof DomainValidationError) {
      throw new BadRequestException(`${error.field} ${error.reason}`);
    }

    throw error;
  }
}
