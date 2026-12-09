import { Module } from '@nestjs/common';

import { PrismaTenantDirectory } from '../shared/infrastructure/prisma-tenant.directory.js';
import { TenantDirectory } from '../shared/application/tenant-directory.js';
import { TenantGuard } from '../shared/api/tenant-context.js';
import type { CampaignRuleContext, NotificationRuleContext } from './domain/contexts.js';
import { RuleEngine } from './domain/rule.js';
import { SuppressionRule } from './domain/suppression.rule.js';
import { QuietHoursRule } from './domain/quiet-hours.rule.js';
import { CreditCheckRule } from './domain/credit-check.rule.js';
import { QuotaStore } from './application/quota.store.js';
import { PrismaQuotaStore } from './infrastructure/prisma-quota.store.js';
import { SuppressionStore } from './application/suppression.store.js';
import { Suppressions } from './application/suppressions.js';
import { SuppressionsController } from './api/suppressions.controller.js';
import { PrismaSuppressionStore } from './infrastructure/prisma-suppression.store.js';
import { DedupRule } from './domain/dedup.rule.js';
import { DedupStore } from './application/dedup.store.js';
import { RedisDedupStore } from './infrastructure/redis-dedup.store.js';
import { RULES_CONFIG, rulesConfig, type RulesConfig } from './rules.config.js';

/** The notification pipeline: suppression, quiet hours, dedup (S2, S3, S6). */
export const NOTIFICATION_RULE_ENGINE = 'NOTIFICATION_RULE_ENGINE';

/** The campaign pipeline: the tenant credit check (S5). */
export const CAMPAIGN_RULE_ENGINE = 'CAMPAIGN_RULE_ENGINE';

/**
 * The rules module owns the policy and its supporting list. Each rule is provided by the
 * story that adds it and appended to its pipeline's factory, so the order is visible here.
 */
@Module({
  controllers: [SuppressionsController],
  providers: [
    Suppressions,
    SuppressionRule,
    QuietHoursRule,
    CreditCheckRule,
    { provide: SuppressionStore, useClass: PrismaSuppressionStore },
    { provide: QuotaStore, useClass: PrismaQuotaStore },
    { provide: RULES_CONFIG, useFactory: (): RulesConfig => rulesConfig() },
    { provide: DedupStore, useClass: RedisDedupStore },
    {
      provide: DedupRule,
      useFactory: (store: DedupStore, config: RulesConfig): DedupRule =>
        new DedupRule(store, config.dedupWindowMs),
      inject: [DedupStore, RULES_CONFIG],
    },
    { provide: TenantDirectory, useClass: PrismaTenantDirectory },
    TenantGuard,
    {
      provide: NOTIFICATION_RULE_ENGINE,
      useFactory: (
        suppression: SuppressionRule,
        quietHours: QuietHoursRule,
        dedup: DedupRule,
      ): RuleEngine<NotificationRuleContext> =>
        new RuleEngine<NotificationRuleContext>([suppression, quietHours, dedup]),
      inject: [SuppressionRule, QuietHoursRule, DedupRule],
    },
    {
      provide: CAMPAIGN_RULE_ENGINE,
      useFactory: (credit: CreditCheckRule): RuleEngine<CampaignRuleContext> =>
        new RuleEngine<CampaignRuleContext>([credit]),
      inject: [CreditCheckRule],
    },
  ],
  exports: [NOTIFICATION_RULE_ENGINE, CAMPAIGN_RULE_ENGINE, QuotaStore],
})
export class RulesModule {}
