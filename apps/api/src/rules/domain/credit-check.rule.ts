import { Injectable } from '@nestjs/common';

import type { CampaignRuleContext } from '../domain/contexts.js';
import type { Rule, RuleOutcome } from '../domain/rule.js';

/**
 * The tenant credit check (FR-28). It runs on the campaign pipeline: an upload that needs
 * more messages than the tenant has left is refused before a row is kept. `remainingMessages`
 * is resolved once per upload by the use case (the tighter of the monthly remainder and the
 * credit balance), so this rule stays a pure policy decision and a large stream costs one
 * lookup, not one per batch.
 */
@Injectable()
export class CreditCheckRule implements Rule<CampaignRuleContext> {
  readonly name = 'credit-check';

  evaluate(context: CampaignRuleContext): RuleOutcome | null {
    if (context.remainingMessages <= 0) {
      return {
        action: 'REJECT',
        reason: 'the tenant has no message quota left in this period',
      };
    }

    if (context.requestedMessages > context.remainingMessages) {
      return {
        action: 'REJECT',
        reason: `the campaign needs ${context.requestedMessages} messages but only ${context.remainingMessages} remain`,
      };
    }

    return null;
  }
}
