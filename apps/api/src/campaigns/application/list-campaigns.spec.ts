import { describe, expect, it } from 'vitest';

import { Campaign } from '../domain/campaign.js';
import { TenantId } from '../../shared/domain/tenant-id.js';
import type { CampaignPageQuery, CampaignPageResult } from './campaign-page.js';
import { ListCampaigns } from './list-campaigns.js';
import { CampaignRepository, type BatchWriteResult } from './ports.js';

const tenantId = TenantId.create('6b17db32-f358-45c1-8a4f-0d5c3c5f0f11');

class FakeRepository extends CampaignRepository {
  lastQuery: CampaignPageQuery | null = null;

  constructor(private readonly result: CampaignPageResult) {
    super();
  }

  create(): Promise<void> {
    return Promise.resolve();
  }

  appendBatch(): Promise<BatchWriteResult> {
    return Promise.resolve({ recipients: 0, jobs: 0 });
  }

  finish(): Promise<void> {
    return Promise.resolve();
  }

  discard(): Promise<void> {
    return Promise.resolve();
  }

  findPage(query: CampaignPageQuery): Promise<CampaignPageResult> {
    this.lastQuery = query;
    return Promise.resolve(this.result);
  }

  findDetails(): Promise<null> {
    return Promise.resolve(null);
  }

  countInFlight(): Promise<number> {
    return Promise.resolve(0);
  }

  requeueFailures(): Promise<null> {
    return Promise.resolve(null);
  }
}

function snapshot(name: string) {
  return Campaign.create({
    tenantId,
    name,
    channel: 'EMAIL',
    template: 'Hello',
  }).toSnapshot();
}

const query: CampaignPageQuery = {
  tenantId,
  page: 2,
  pageSize: 20,
  order: 'desc',
};

describe('ListCampaigns', () => {
  it('returns the rows with the page envelope and the real total', async () => {
    const repository = new FakeRepository({ items: [snapshot('A'), snapshot('B')], total: 42 });

    const page = await new ListCampaigns(repository).execute(query);

    expect(page.data.map((campaign) => campaign.name)).toEqual(['A', 'B']);
    expect(page).toMatchObject({ page: 2, pageSize: 20, total: 42, totalPages: 3 });
    expect(repository.lastQuery).toBe(query);
  });

  it('rounds the page count up and reports zero pages for an empty list', async () => {
    const empty = await new ListCampaigns(new FakeRepository({ items: [], total: 0 })).execute({
      ...query,
      page: 1,
    });
    const exact = await new ListCampaigns(new FakeRepository({ items: [], total: 40 })).execute(
      query,
    );

    expect(empty).toMatchObject({ total: 0, totalPages: 0, data: [] });
    expect(exact.totalPages).toBe(2);
  });
});
