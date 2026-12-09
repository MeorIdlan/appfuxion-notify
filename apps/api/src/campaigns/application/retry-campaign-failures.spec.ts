import { describe, expect, it } from 'vitest';

import type { CampaignPageResult } from './campaign-page.js';
import { CampaignRepository, type BatchWriteResult, type RequeueOutcome } from './ports.js';
import { RetryCampaignFailuresService } from './retry-campaign-failures.js';
import { TenantId } from '../../shared/domain/tenant-id.js';

const tenantId = TenantId.create('6b17db32-f358-45c1-8a4f-0d5c3c5f0f11');
const CAMPAIGN_ID = '0f3d0d1e-9a4a-4a6a-9a1a-1a2b3c4d5e6f';

class FakeRepository extends CampaignRepository {
  lastCall: { tenantId: TenantId; campaignId: string; now: Date } | null = null;

  constructor(private readonly outcome: RequeueOutcome | null) {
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

  findPage(): Promise<CampaignPageResult> {
    return Promise.resolve({ items: [], total: 0 });
  }

  findDetails(): Promise<null> {
    return Promise.resolve(null);
  }

  countInFlight(): Promise<number> {
    return Promise.resolve(0);
  }

  requeueFailures(
    calledTenant: TenantId,
    campaignId: string,
    now: Date,
  ): Promise<RequeueOutcome | null> {
    this.lastCall = { tenantId: calledTenant, campaignId, now };
    return Promise.resolve(this.outcome);
  }
}

describe('RetryCampaignFailuresService', () => {
  it('reports how many jobs went back to the queue and the campaign status', async () => {
    const repository = new FakeRepository({ requeued: 3, status: 'RUNNING' });

    const result = await new RetryCampaignFailuresService(repository).execute({
      tenantId,
      campaignId: CAMPAIGN_ID,
    });

    expect(result).toEqual({ campaignId: CAMPAIGN_ID, requeued: 3, status: 'RUNNING' });
    expect(repository.lastCall?.campaignId).toBe(CAMPAIGN_ID);
    expect(repository.lastCall?.now).toBeInstanceOf(Date);
  });

  it('reports zero when there was nothing to requeue', async () => {
    const result = await new RetryCampaignFailuresService(
      new FakeRepository({ requeued: 0, status: 'COMPLETED' }),
    ).execute({ tenantId, campaignId: CAMPAIGN_ID });

    expect(result).toEqual({ campaignId: CAMPAIGN_ID, requeued: 0, status: 'COMPLETED' });
  });

  it('returns null for a campaign the tenant cannot see', async () => {
    const result = await new RetryCampaignFailuresService(new FakeRepository(null)).execute({
      tenantId,
      campaignId: CAMPAIGN_ID,
    });

    expect(result).toBeNull();
  });

  it('normalises the id before using it', async () => {
    const repository = new FakeRepository({ requeued: 1, status: 'RUNNING' });

    await new RetryCampaignFailuresService(repository).execute({
      tenantId,
      campaignId: `  ${CAMPAIGN_ID.toUpperCase()} `,
    });

    expect(repository.lastCall?.campaignId).toBe(CAMPAIGN_ID);
  });

  it.each(['', 'not-a-uuid'])('rejects a malformed id before the store: %s', async (campaignId) => {
    await expect(
      new RetryCampaignFailuresService(
        new FakeRepository({ requeued: 0, status: 'RUNNING' }),
      ).execute({ tenantId, campaignId }),
    ).rejects.toThrow(/id: must be a campaign uuid/);
  });
});
