import { describe, expect, it } from 'vitest';

import { DomainValidationError } from '../../shared/domain/errors.js';
import { parseListCampaignsQuery } from './list-campaigns-query.js';

describe('parseListCampaignsQuery', () => {
  it('defaults to the newest first page of twenty', () => {
    expect(parseListCampaignsQuery({})).toEqual({
      page: 1,
      pageSize: 20,
      status: undefined,
      channel: undefined,
      search: undefined,
      order: 'desc',
    });
  });

  it('reads every filter the dashboard sends', () => {
    expect(
      parseListCampaignsQuery({
        page: '2',
        pageSize: '50',
        status: 'RUNNING',
        channel: 'SMS',
        search: '  winter sale ',
        order: 'asc',
      }),
    ).toEqual({
      page: 2,
      pageSize: 50,
      status: 'RUNNING',
      channel: 'SMS',
      search: 'winter sale',
      order: 'asc',
    });
  });

  it('clamps a page size above the cap to the cap', () => {
    expect(parseListCampaignsQuery({ pageSize: '5000' }).pageSize).toBe(100);
  });

  it('treats an empty value as absent', () => {
    const query = parseListCampaignsQuery({ status: '', channel: '', search: '', order: '' });

    expect(query).toMatchObject({ status: undefined, channel: undefined, search: undefined });
    expect(query.order).toBe('desc');
  });

  it.each([
    ['page', { page: '0' }],
    ['page', { page: '-1' }],
    ['page', { page: 'two' }],
    ['page', { page: '1.5' }],
    ['pageSize', { pageSize: '0' }],
    ['status', { status: 'DRAFT' }],
    ['channel', { channel: 'FAX' }],
    ['order', { order: 'newest' }],
    ['search', { search: 'x'.repeat(121) }],
  ])('rejects a bad %s', (field, raw) => {
    try {
      parseListCampaignsQuery(raw);
    } catch (error) {
      expect(error).toBeInstanceOf(DomainValidationError);
      expect((error as DomainValidationError).field).toBe(field);
      return;
    }
    throw new Error('expected a DomainValidationError');
  });
});
