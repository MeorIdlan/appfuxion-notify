import { describe, expect, it } from 'vitest';

import { DomainValidationError } from '../../shared/domain/errors.js';
import { RecipientRow } from './recipient-row.js';

function rejection(build: () => unknown): DomainValidationError {
  try {
    build();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainValidationError);
    return error as DomainValidationError;
  }
  throw new Error('expected a DomainValidationError');
}

describe('RecipientRow', () => {
  it('requires an email for an EMAIL campaign', () => {
    const error = rejection(() =>
      RecipientRow.create({ recipientId: 'r1', email: null, phone: '+60123456789' }, 'EMAIL'),
    );

    expect(error.field).toBe('email');
  });

  it('requires a phone for an SMS campaign', () => {
    const error = rejection(() =>
      RecipientRow.create({ recipientId: 'r1', email: 'p@example.com', phone: null }, 'SMS'),
    );

    expect(error.field).toBe('phone');
  });

  it('accepts a recipient id alone for PUSH', () => {
    const row = RecipientRow.create({ recipientId: 'r1', email: null, phone: null }, 'PUSH');

    expect(row.recipientId).toBe('r1');
    expect(row.email).toBeNull();
  });

  it('normalises both contacts when present', () => {
    const row = RecipientRow.create(
      { recipientId: 'r1', email: 'P@Example.com', phone: '00 60 12 345 6789' },
      'EMAIL',
    );

    expect(row.email?.value).toBe('p@example.com');
    expect(row.phone?.value).toBe('+60123456789');
  });

  it('rejects a missing recipient id', () => {
    expect(
      rejection(() =>
        RecipientRow.create({ recipientId: ' ', email: 'p@example.com', phone: null }, 'EMAIL'),
      ).field,
    ).toBe('recipientId');
  });

  it('rejects a recipient id longer than 128 characters', () => {
    expect(
      rejection(() =>
        RecipientRow.create(
          { recipientId: 'r'.repeat(129), email: 'p@example.com', phone: null },
          'EMAIL',
        ),
      ).reason,
    ).toMatch(/128/);
  });

  it('rejects an invalid contact even when the channel does not need it', () => {
    expect(
      rejection(() =>
        RecipientRow.create({ recipientId: 'r1', email: 'not-an-email', phone: null }, 'PUSH'),
      ).field,
    ).toBe('email');
  });

  it('keeps a valid zone and refuses an unknown one', () => {
    const row = RecipientRow.create(
      { recipientId: 'r1', email: 'p@example.com', phone: null, timezone: 'America/New_York' },
      'EMAIL',
    );

    expect(row.timezone).toBe('America/New_York');
    expect(
      rejection(() =>
        RecipientRow.create(
          { recipientId: 'r1', email: 'p@example.com', phone: null, timezone: 'Mars/Olympus' },
          'EMAIL',
        ),
      ).field,
    ).toBe('timezone');
  });

  it('inherits the default zone only when the row has none', () => {
    const withZone = RecipientRow.create(
      { recipientId: 'r1', email: 'p@example.com', phone: null, timezone: 'America/New_York' },
      'EMAIL',
    ).withDefaultTimezone('Asia/Kuala_Lumpur');
    const withoutZone = RecipientRow.create(
      { recipientId: 'r2', email: 'p2@example.com', phone: null },
      'EMAIL',
    ).withDefaultTimezone('Asia/Kuala_Lumpur');

    expect(withZone.timezone).toBe('America/New_York');
    expect(withoutZone.timezone).toBe('Asia/Kuala_Lumpur');
  });
});
