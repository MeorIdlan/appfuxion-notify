import { Module } from '@nestjs/common';

import type { CampaignRuleContext, NotificationRuleContext } from './domain/contexts.js';
import { RuleEngine } from './domain/rule.js';

/** The notification pipeline: suppression, quiet hours, dedup (S2, S3, S6). */
export const NOTIFICATION_RULE_ENGINE = 'NOTIFICATION_RULE_ENGINE';

/** The campaign pipeline: the tenant credit check (S5). */
export const CAMPAIGN_RULE_ENGINE = 'CAMPAIGN_RULE_ENGINE';

/**
 * The rules module owns the policy, not the data: each rule is provided by the story that
 * adds it and appended to its pipeline's factory, so the order is visible in one place.
 */
@Module({
  providers: [
    {
      provide: NOTIFICATION_RULE_ENGINE,
      useFactory: (): RuleEngine<NotificationRuleContext> =>
        new RuleEngine<NotificationRuleContext>(),
    },
    {
      provide: CAMPAIGN_RULE_ENGINE,
      useFactory: (): RuleEngine<CampaignRuleContext> => new RuleEngine<CampaignRuleContext>(),
    },
  ],
  exports: [NOTIFICATION_RULE_ENGINE, CAMPAIGN_RULE_ENGINE],
})
export class RulesModule {}
