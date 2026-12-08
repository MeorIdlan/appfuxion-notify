import { describe, expect, it } from 'vitest';

import { CampaignName } from './campaign-name.js';
import { DomainValidationError } from '../../shared/domain/errors.js';

function reasonFor(build: () => unknown): DomainValidationError {
  try {
    build();
  } catch (error) {
    expect(error).toBeInstanceOf(DomainValidationError);
    return error as DomainValidationError;
  }
  throw new Error('expected a DomainValidationError');
}

describe('CampaignName', () => {
  it('trims and keeps a normal name', () => {
    expect(CampaignName.create('  Winter sale  ').value).toBe('Winter sale');
  });

  it('rejects an empty name', () => {
    expect(reasonFor(() => CampaignName.create('   ')).reason).toMatch(/required/i);
  });

  it('rejects a name longer than 120 characters', () => {
    expect(reasonFor(() => CampaignName.create('a'.repeat(121))).reason).toMatch(/120/);
  });

  it('rejects control characters', () => {
    expect(reasonFor(() => CampaignName.create('Winter\u0000sale')).reason).toMatch(/control/i);
  });
});
