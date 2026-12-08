import { describe, expect, it } from 'vitest';

import { CampaignName } from './campaign-name.js';
import { EmailAddress } from './email-address.js';
import { DomainValidationError } from './errors.js';
import { PhoneNumber } from './phone-number.js';
import { RecipientRow } from './recipient-row.js';
import { TenantId } from './tenant-id.js';

const TENANT_ID = '6b17db32-f358-45c1-8a4f-0d5c3c5f0f11';

function rejection(build: () => unknown): DomainValidationError {
  try {
    build();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainValidationError);
    return error as DomainValidationError;
  }
  throw new Error('expected a DomainValidationError');
}

describe('TenantId', () => {
  it('accepts a uuid and keeps it', () => {
    expect(TenantId.create(TENANT_ID).value).toBe(TENANT_ID);
  });

  it('trims surrounding whitespace', () => {
    expect(TenantId.create(`  ${TENANT_ID} `).value).toBe(TENANT_ID);
  });

  it('rejects anything that is not a uuid, naming the field', () => {
    const error = rejection(() => TenantId.create('acme'));

    expect(error.field).toBe('tenantId');
    expect(error.reason).toMatch(/uuid/i);
  });

  it('compares by value', () => {
    expect(TenantId.create(TENANT_ID).equals(TenantId.create(TENANT_ID))).toBe(true);
    expect(
      TenantId.create(TENANT_ID).equals(TenantId.create('00000000-0000-4000-8000-000000000000')),
    ).toBe(false);
  });
});

describe('CampaignName', () => {
  it('trims and keeps a normal name', () => {
    expect(CampaignName.create('  Winter sale  ').value).toBe('Winter sale');
  });

  it('rejects an empty name', () => {
    expect(rejection(() => CampaignName.create('   ')).reason).toMatch(/required/i);
  });

  it('rejects a name longer than 120 characters', () => {
    expect(rejection(() => CampaignName.create('a'.repeat(121))).reason).toMatch(/120/);
  });

  it('rejects control characters', () => {
    expect(rejection(() => CampaignName.create('Winter\u0000sale')).reason).toMatch(/control/i);
  });
});

describe('EmailAddress', () => {
  it('keeps a valid address lower-cased', () => {
    expect(EmailAddress.create(' Person@Example.COM ').value).toBe('person@example.com');
  });

  it.each(['no-at-sign', 'two@@example.com', 'trailing@example.', 'spaces in@example.com'])(
    'rejects %s',
    (value) => {
      expect(rejection(() => EmailAddress.create(value)).reason).toMatch(/email/i);
    },
  );

  it('masks itself for logs', () => {
    expect(EmailAddress.create('person@example.com').masked()).toBe('p***@example.com');
  });
});

describe('PhoneNumber', () => {
  it('normalises separators and a 00 prefix', () => {
    expect(PhoneNumber.create('+60 12-345 6789').value).toBe('+60123456789');
    expect(PhoneNumber.create('0060123456789').value).toBe('+60123456789');
  });

  it('keeps a plain national number', () => {
    expect(PhoneNumber.create('0123456789').value).toBe('0123456789');
  });

  it.each(['12345', 'not-a-number', '+60 (12) abc'])('rejects %s', (value) => {
    expect(rejection(() => PhoneNumber.create(value)).reason).toMatch(/phone/i);
  });

  it('masks itself for logs, keeping the last two digits', () => {
    expect(PhoneNumber.create('+60123456789').masked()).toBe('**********89');
  });
});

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
});
