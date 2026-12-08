import { createHash, randomUUID } from 'node:crypto';

import { isChannel, type Channel, type CampaignStatus } from '@appfuxion/shared';

import { CampaignName } from './campaign-name.js';
import { DomainValidationError } from './errors.js';
import type { TenantId } from './tenant-id.js';

const MAX_TEMPLATE_LENGTH = 2000;

export interface CampaignSnapshot {
  id: string;
  tenantId: string;
  name: string;
  channel: Channel;
  template: string;
  scheduleTime: Date | null;
  status: CampaignStatus;
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  createdAt: Date;
}

export interface CreateCampaignInput {
  tenantId: TenantId;
  name: string;
  channel: string;
  template: string;
  scheduleTime?: Date | null;
  id?: string;
  now?: Date;
}

/**
 * The campaign aggregate (FR-20). It owns its invariants, its counters and the
 * idempotency key its jobs carry, so no service below it re-derives any of them.
 */
export class Campaign {
  private constructor(
    readonly id: string,
    readonly tenantId: TenantId,
    readonly name: CampaignName,
    readonly channel: Channel,
    readonly template: string,
    readonly scheduleTime: Date | null,
    readonly createdAt: Date,
    private status: CampaignStatus,
    private counts: { totalRecipients: number; sentCount: number; failedCount: number },
  ) {}

  static create(input: CreateCampaignInput): Campaign {
    if (!isChannel(input.channel)) {
      throw new DomainValidationError('channel', 'must be one of EMAIL, SMS, PUSH');
    }

    const template = input.template.trim();

    if (template.length === 0) {
      throw new DomainValidationError('template', 'is required');
    }

    if (template.length > MAX_TEMPLATE_LENGTH) {
      throw new DomainValidationError(
        'template',
        `must be at most ${MAX_TEMPLATE_LENGTH} characters`,
      );
    }

    return new Campaign(
      input.id ?? randomUUID(),
      input.tenantId,
      CampaignName.create(input.name),
      input.channel,
      template,
      input.scheduleTime ?? null,
      input.now ?? new Date(),
      'SCHEDULED',
      { totalRecipients: 0, sentCount: 0, failedCount: 0 },
    );
  }

  /**
   * One stable key per (tenant, campaign, recipient, channel, template). The database
   * refuses a second job with the same key, so a replayed upload cannot send twice (FR-15).
   */
  idempotencyKeyFor(recipientId: string): string {
    return createHash('sha256')
      .update(
        [
          this.tenantId.value,
          this.id,
          recipientId,
          this.channel,
          createHash('sha256').update(this.template).digest('hex'),
        ].join(':'),
      )
      .digest('hex');
  }

  /** Recipients actually stored for this campaign (duplicates are not counted twice). */
  recordAccepted(count: number): void {
    this.counts.totalRecipients += count;
  }

  /** Delivery outcomes; the delivery engine calls this once per processed batch. */
  recordDelivery(sent: number, failed: number): void {
    this.counts.sentCount += sent;
    this.counts.failedCount += failed;
  }

  complete(): void {
    this.status = 'COMPLETED';
  }

  fail(): void {
    this.status = 'FAILED';
  }

  get totalRecipients(): number {
    return this.counts.totalRecipients;
  }

  get sentCount(): number {
    return this.counts.sentCount;
  }

  get failedCount(): number {
    return this.counts.failedCount;
  }

  get currentStatus(): CampaignStatus {
    return this.status;
  }

  toSnapshot(): CampaignSnapshot {
    return {
      id: this.id,
      tenantId: this.tenantId.value,
      name: this.name.value,
      channel: this.channel,
      template: this.template,
      scheduleTime: this.scheduleTime,
      status: this.status,
      totalRecipients: this.counts.totalRecipients,
      sentCount: this.counts.sentCount,
      failedCount: this.counts.failedCount,
      createdAt: this.createdAt,
    };
  }
}
