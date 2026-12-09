import { Injectable } from '@nestjs/common';
import type { Channel } from '@appfuxion/shared';

import { SuppressionStore } from '../application/suppression.store.js';
import type { NotificationRuleContext } from './contexts.js';
import type { Rule, RuleOutcome } from './rule.js';

interface AddressQuery {
  tenantId: string;
  channel: Channel;
  entries: { index: number; address: string }[];
}

/**
 * Global suppression (FR-25): an address on the tenant's opt-out list is never sent to. The
 * rule answers a whole ingest batch with one query per (tenant, channel), so the pre-enqueue
 * check costs one lookup per batch rather than one per recipient.
 */
@Injectable()
export class SuppressionRule implements Rule<NotificationRuleContext> {
  readonly name = 'suppression';

  constructor(private readonly store: SuppressionStore) {}

  evaluate(context: NotificationRuleContext): Promise<RuleOutcome | null> {
    return this.evaluateMany([context]).then(([outcome]) => outcome ?? null);
  }

  async evaluateMany(
    contexts: readonly NotificationRuleContext[],
  ): Promise<readonly (RuleOutcome | null)[]> {
    const outcomes: (RuleOutcome | null)[] = contexts.map(() => null);
    const queries = new Map<string, AddressQuery>();

    contexts.forEach((context, index) => {
      const address = addressOf(context);

      if (address === null) {
        return;
      }

      const key = `${context.tenantId}:${context.channel}`;
      const query = queries.get(key) ?? {
        tenantId: context.tenantId,
        channel: context.channel,
        entries: [],
      };

      query.entries.push({ index, address });
      queries.set(key, query);
    });

    await Promise.all(
      [...queries.values()].map(async (query) => {
        const suppressed = await this.store.suppressedAddresses(
          query.tenantId,
          query.channel,
          query.entries.map((entry) => entry.address),
        );

        for (const entry of query.entries) {
          if (suppressed.has(entry.address)) {
            outcomes[entry.index] = {
              action: 'SKIP',
              reason: 'recipient is on the suppression list',
            };
          }
        }
      }),
    );

    return outcomes;
  }
}

/** The address this channel sends to; null when the row has none (validation rejects it). */
function addressOf(context: NotificationRuleContext): string | null {
  switch (context.channel) {
    case 'EMAIL':
      return context.recipient.email;
    case 'SMS':
      return context.recipient.phone;
    case 'PUSH':
      return context.recipient.recipientId;
  }
}
