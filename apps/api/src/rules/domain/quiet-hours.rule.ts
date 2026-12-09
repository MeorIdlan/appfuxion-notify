import { Injectable } from '@nestjs/common';

import type { NotificationRuleContext } from './contexts.js';
import { localTime, nextLocalHour } from './local-time.js';
import type { Rule, RuleOutcome } from './rule.js';

/** FR-26: no SMS or push between 22:00 and 08:00 in the recipient's local time. */
export const QUIET_HOURS_START = 22;
export const QUIET_HOURS_END = 8;

/**
 * Quiet hours (FR-26). SMS and push are personal channels, so they wait for the recipient's
 * morning; email and anything the campaign marks transactional are not delayed. The message
 * keeps its idempotency key and retry budget and the feeder resumes it at `delayUntil`.
 */
@Injectable()
export class QuietHoursRule implements Rule<NotificationRuleContext> {
  readonly name = 'quiet-hours';

  evaluate(context: NotificationRuleContext): RuleOutcome | null {
    if (context.transactional || context.channel === 'EMAIL') {
      return null;
    }

    const zone = context.recipient.timezone;

    let localHour: number;

    try {
      localHour = localTime(zone, context.now).hour;
    } catch {
      // An unusable zone cannot be measured; holding every message forever is worse than
      // sending it now. Ingest validates the CSV's zone, so this is the tenant fallback case.
      return null;
    }

    if (localHour >= QUIET_HOURS_END && localHour < QUIET_HOURS_START) {
      return null;
    }

    const start = String(QUIET_HOURS_START).padStart(2, '0');
    const end = String(QUIET_HOURS_END).padStart(2, '0');

    return {
      action: 'DELAY',
      reason: `quiet hours (${start}:00-${end}:00) in ${zone}`,
      delayUntil: nextLocalHour(zone, context.now, QUIET_HOURS_END),
    };
  }
}
