import { describe, expect, it } from 'vitest';

import { Campaign } from '../domain/campaign.js';
import { deliveryConfig } from '../../delivery/delivery.config.js';
import { TenantId } from '../../shared/domain/tenant-id.js';
import type { CampaignMeasurement } from './campaign-metrics.js';
import { GetCampaign } from './get-campaign.js';
import { CampaignRepository, type BatchWriteResult } from './ports.js';

const tenantId = TenantId.create('6b17db32-f358-45c1-8a4f-0d5c3c5f0f11');
const campaign = Campaign.create({
  id: '0f3d0d1e-9a4a-4a6a-9a1a-1a2b3c4d5e6f',
  tenantId,
  name: 'Winter sale',
  channel: 'EMAIL',
  template: 'Hello',
});
campaign.recordAccepted(4);

class FakeRepository extends CampaignRepository {
  constructor(private readonly measurement: CampaignMeasurement | null) {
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

  findPage() {
    return Promise.resolve({ items: [], total: 0 });
  }

  findDetails(): Promise<CampaignMeasurement | null> {
    return Promise.resolve(this.measurement);
  }

  countInFlight(): Promise<number> {
    return Promise.resolve(0);
  }

  requeueFailures(): Promise<null> {
    return Promise.resolve(null);
  }
}

const measurement: CampaignMeasurement = {
  campaign: campaign.toSnapshot(),
  statusCounts: { SENT: 3, FAILED: 1 },
  throughputPerMinute: 12,
  retryQueueSize: 2,
  failures: [{ reason: 'provider_timeout', count: 1 }],
};

describe('GetCampaign', () => {
  const config = deliveryConfig({});

  it('returns the campaign with its metrics', async () => {
    const result = await new GetCampaign(new FakeRepository(measurement), config).execute({
      tenantId,
      campaignId: '0F3D0D1E-9A4A-4A6A-9A1A-1A2B3C4D5E6F',
    });

    expect(result?.campaign.name).toBe('Winter sale');
    expect(result?.metrics).toMatchObject({
      deliveryRate: 0.75,
      throughputPerMinute: 12,
      retryQueueSize: 2,
      errorBreakdown: [{ reason: 'provider_timeout', count: 1 }],
    });
  });

  it('estimates a finish only for work that is still to be delivered', async () => {
    const finished = await new GetCampaign(new FakeRepository(measurement), config).execute({
      tenantId,
      campaignId: '0f3d0d1e-9a4a-4a6a-9a1a-1a2b3c4d5e6f',
    });

    expect(finished?.metrics.estimatedFinishAt).toBeNull();

    const running = await new GetCampaign(
      new FakeRepository({ ...measurement, statusCounts: { SENT: 3, PENDING: 200_000 } }),
      config,
    ).execute({ tenantId, campaignId: '0f3d0d1e-9a4a-4a6a-9a1a-1a2b3c4d5e6f' });

    const estimate = running?.metrics.estimatedFinishAt;
    const minutes = (estimate!.getTime() - Date.now()) / 60_000;

    // 95/min sustained (rate 100 minus a burst of 5) drains 200,000 in ~2,105 minutes.
    expect(minutes).toBeGreaterThan(200_000 / 95 - 1);
    expect(minutes).toBeLessThanOrEqual(200_000 / 95 + 1);
  });

  it('returns null for a campaign the tenant cannot see', async () => {
    const result = await new GetCampaign(new FakeRepository(null), config).execute({
      tenantId,
      campaignId: '0f3d0d1e-9a4a-4a6a-9a1a-1a2b3c4d5e6f',
    });

    expect(result).toBeNull();
  });

  it.each(['', 'not-a-uuid', '123', '0f3d0d1e-9a4a-4a6a'])(
    'rejects a malformed id before touching the store: %s',
    async (campaignId) => {
      await expect(
        new GetCampaign(new FakeRepository(measurement), config).execute({ tenantId, campaignId }),
      ).rejects.toThrow(/id: must be a campaign uuid/);
    },
  );
});
