import { describe, expect, it } from 'vitest';

import { CorrelationId } from './correlation-id.js';
import { EmailAddress } from './email-address.js';
import { DomainValidationError } from './errors.js';
import { PhoneNumber } from './phone-number.js';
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

describe('CorrelationId', () => {
  it('keeps a caller-supplied id, trimmed', () => {
    expect(CorrelationId.create('  req-42 ').value).toBe('req-42');
  });

  it('generates one when the caller has none', () => {
    const generated = CorrelationId.generate();

    expect(generated.value).toMatch(/^[0-9a-f-]{36}$/);
    expect(CorrelationId.generate().value).not.toBe(generated.value);
  });

  it('takes the caller value when there is one, otherwise generates', () => {
    expect(CorrelationId.fromHeader('abc').value).toBe('abc');
    expect(CorrelationId.fromHeader(undefined).value).not.toBe('abc');
    expect(CorrelationId.fromHeader('   ').value).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('rejects an id that is too long or carries control characters', () => {
    expect(rejection(() => CorrelationId.create('x'.repeat(129))).field).toBe('correlationId');
    expect(rejection(() => CorrelationId.create('bad\nid')).field).toBe('correlationId');
  });
});
