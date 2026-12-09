import { createHash } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';

import { logEvent } from '../../observability/structured-log.js';
import { DedupStore, DEDUP_WINDOW_MS } from '../application/dedup.store.js';
import type { NotificationRuleContext } from './contexts.js';
import type { Rule, RuleOutcome } from './rule.js';

/**
 * Deduplication (FR-29): the same exact message is not sent twice inside five minutes. The
 * rule runs in the worker, after quiet hours, so a message held overnight is fingerprinted
 * when it is actually about to be sent, not when it was uploaded. The key is the tenant,
 * channel, address, template and rendered body — the message, not the campaign.
 */
@Injectable()
export class DedupRule implements Rule<NotificationRuleContext> {
  readonly name = 'dedup';

  private readonly logger = new Logger(DedupRule.name);

  constructor(
    private readonly store: DedupStore,
    private readonly windowMs: number = DEDUP_WINDOW_MS,
  ) {}

  async evaluate(context: NotificationRuleContext): Promise<RuleOutcome | null> {
    if (context.jobId === null) {
      // Ingest has no send yet; the key is claimed when a worker is about to send.
      return null;
    }

    let allowed: boolean;

    try {
      allowed = await this.store.claim(dedupKey(context), context.jobId, this.windowMs);
    } catch (error) {
      // Failing closed would drop a legitimate message; the job's own idempotency key still
      // prevents replay of the same job, so the narrow duplicate window is the safer loss.
      logEvent(this.logger, 'rules.dedup.unavailable', {
        tenantId: context.tenantId,
        campaignId: context.campaignId,
        notificationId: context.jobId,
        status: 'UNAVAILABLE',
        reason: describe(error),
      });

      return null;
    }

    return allowed
      ? null
      : { action: 'DISCARD', reason: 'the same message was sent in the last 5 minutes' };
  }
}

/** The exact message: tenant, channel, address, template and rendered body. */
export function dedupKey(context: NotificationRuleContext): string {
  const address =
    context.channel === 'EMAIL'
      ? (context.recipient.email ?? '')
      : context.channel === 'SMS'
        ? (context.recipient.phone ?? '')
        : context.recipient.recipientId;

  return `notify:dedup:${createHash('sha256')
    .update(
      [
        context.tenantId,
        context.channel,
        address,
        createHash('sha256').update(context.template).digest('hex'),
        createHash('sha256').update(context.body).digest('hex'),
      ].join(':'),
    )
    .digest('hex')}`;
}

function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
