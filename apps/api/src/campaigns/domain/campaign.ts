import { createHash, randomUUID } from 'node:crypto';

import { isChannel, type Channel, type CampaignStatus } from '@appfuxion/shared';

import { CampaignName } from './campaign-name.js';
import { domainEvent, type DomainEvent } from '../../shared/domain/domain-event.js';
import { DomainValidationError } from '../../shared/domain/errors.js';
import { TenantId } from '../../shared/domain/tenant-id.js';

const MAX_TEMPLATE_LENGTH = 2000;

export interface CampaignSnapshot {
  id: string;
  tenantId: string;
  name: string;
  channel: Channel;
  template: string;
  scheduleTime: Date | null;
  transactional: boolean;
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
  transactional?: boolean;
  id?: string;
  now?: Date;
}

/**
 * The campaign aggregate (FR-20). It owns its invariants, its counters, the idempotency
 * key its jobs carry and the events its state changes raise; a repository drains the
 * events into the outbox in the same transaction that stores the change.
 */
export class Campaign {
  private readonly events: DomainEvent[] = [];

  private constructor(
    readonly id: string,
    readonly tenantId: TenantId,
    readonly name: CampaignName,
    readonly channel: Channel,
    readonly template: string,
    readonly scheduleTime: Date | null,
    readonly transactional: boolean,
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

    const campaign = new Campaign(
      input.id ?? randomUUID(),
      input.tenantId,
      CampaignName.create(input.name),
      input.channel,
      template,
      input.scheduleTime ?? null,
      input.transactional ?? false,
      input.now ?? new Date(),
      'SCHEDULED',
      { totalRecipients: 0, sentCount: 0, failedCount: 0 },
    );

    campaign.events.push(
      domainEvent({
        type: 'CampaignCreated',
        tenantId: campaign.tenantId.value,
        aggregateId: campaign.id,
        occurredAt: campaign.createdAt,
        payload: {
          name: campaign.name.value,
          channel: campaign.channel,
          scheduleTime: campaign.scheduleTime?.toISOString() ?? null,
        },
      }),
    );

    return campaign;
  }

  /** Restores an aggregate from storage without raising anything: loading is not a change. */
  static rehydrate(snapshot: CampaignSnapshot): Campaign {
    return new Campaign(
      snapshot.id,
      TenantId.create(snapshot.tenantId),
      CampaignName.create(snapshot.name),
      snapshot.channel,
      snapshot.template,
      snapshot.scheduleTime,
      snapshot.transactional,
      snapshot.createdAt,
      snapshot.status,
      {
        totalRecipients: snapshot.totalRecipients,
        sentCount: snapshot.sentCount,
        failedCount: snapshot.failedCount,
      },
    );
  }

  /** Every recipient and job is stored; the counts are final and the feeder can start. */
  finishIngest(occurredAt: Date = new Date()): void {
    this.events.push(
      domainEvent({
        type: 'CampaignIngestCompleted',
        tenantId: this.tenantId.value,
        aggregateId: this.id,
        occurredAt,
        payload: { totalRecipients: this.counts.totalRecipients },
      }),
    );
  }

  /**
   * A tenant asked to retry failed deliveries. Nothing to retry is not a change, so no
   * event is raised and the status stays where it is.
   */
  requestRetry(requeued: number, occurredAt: Date = new Date()): void {
    if (requeued <= 0) {
      return;
    }

    // A campaign that only partly failed has already reached COMPLETED; putting its failed jobs
    // back means it has work again, so it reopens to RUNNING exactly like a fully failed one.
    if (this.status === 'FAILED' || this.status === 'COMPLETED') {
      this.status = 'RUNNING';
    }

    this.events.push(
      domainEvent({
        type: 'CampaignRetriesRequested',
        tenantId: this.tenantId.value,
        aggregateId: this.id,
        occurredAt,
        payload: { requeued },
      }),
    );
  }

  /** Hands the raised events to the caller and clears them, so none can be stored twice. */
  pullEvents(): DomainEvent[] {
    return this.events.splice(0, this.events.length);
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
      transactional: this.transactional,
      status: this.status,
      totalRecipients: this.counts.totalRecipients,
      sentCount: this.counts.sentCount,
      failedCount: this.counts.failedCount,
      createdAt: this.createdAt,
    };
  }
}
