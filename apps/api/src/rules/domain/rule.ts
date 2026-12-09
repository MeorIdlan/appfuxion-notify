/**
 * The business rules engine (FR-30). Rules are small, named, independently testable pieces
 * of policy: each one looks at a context and either objects with an action or stays silent.
 * The engine runs them in a fixed order and returns the first objection, so a policy change
 * is a new rule (or a new position), never another conditional in the ingest loop or worker.
 */

export const RULE_ACTIONS = ['ALLOW', 'SKIP', 'DELAY', 'DISCARD', 'REJECT'] as const;

export type RuleAction = (typeof RULE_ACTIONS)[number];

/** What a rule says. A rule never returns ALLOW: silence is how it lets the message through. */
export interface RuleOutcome {
  action: Exclude<RuleAction, 'ALLOW'>;
  /** Read by support and the dashboard; never contains PII. */
  reason: string;
  /** Required by DELAY: the moment the message may be sent. */
  delayUntil?: Date;
}

/** What the engine decided, including which rule decided it. */
export interface RuleDecision {
  action: RuleAction;
  rule: string;
  reason: string;
  delayUntil?: Date;
}

/**
 * One rule. `evaluateMany` is for rules whose lookup can answer a whole batch at once (the
 * suppression list does), so a 2M-recipient upload does not cost one query per row. It is an
 * optimisation: a rule without it is evaluated context by context.
 */
export interface Rule<TContext> {
  readonly name: string;
  evaluate(context: TContext): RuleOutcome | null | Promise<RuleOutcome | null>;
  evaluateMany?(contexts: readonly TContext[]): Promise<readonly (RuleOutcome | null)[]>;
}

export class RuleEngine<TContext> {
  constructor(private readonly rules: readonly Rule<TContext>[] = []) {}

  async evaluate(context: TContext): Promise<RuleDecision> {
    const [decision] = await this.evaluateMany([context]);

    return decision ?? allow();
  }

  /**
   * Evaluates every context independently, in rule order. A context a rule has decided is
   * not offered to the rules after it, which is what makes "suppression wins over a delay"
   * true by construction rather than by convention.
   */
  async evaluateMany(contexts: readonly TContext[]): Promise<RuleDecision[]> {
    if (contexts.length === 0) {
      return [];
    }

    const decided: (RuleDecision | null)[] = contexts.map(() => null);

    for (const rule of this.rules) {
      const pending = contexts
        .map((context, index) => ({ context, index }))
        .filter(({ index }) => decided[index] === null);

      if (pending.length === 0) {
        break;
      }

      const outcomes = await this.outcomesFor(
        rule,
        pending.map(({ context }) => context),
      );

      if (outcomes.length !== pending.length) {
        throw new Error(
          `rule ${rule.name} returned ${outcomes.length} outcomes for ${pending.length} contexts`,
        );
      }

      pending.forEach(({ index }, position) => {
        const outcome = outcomes[position];

        if (outcome === undefined || outcome === null) {
          return;
        }

        decided[index] = toDecision(rule.name, outcome);
      });
    }

    return decided.map((decision) => decision ?? allow());
  }

  private outcomesFor(
    rule: Rule<TContext>,
    contexts: TContext[],
  ): Promise<readonly (RuleOutcome | null)[]> {
    if (rule.evaluateMany !== undefined) {
      return rule.evaluateMany(contexts);
    }

    return Promise.all(contexts.map(async (context) => rule.evaluate(context)));
  }
}

function toDecision(rule: string, outcome: RuleOutcome): RuleDecision {
  if (outcome.action === 'DELAY' && outcome.delayUntil === undefined) {
    throw new Error(`rule ${rule} returned DELAY without delayUntil`);
  }

  return {
    action: outcome.action,
    rule,
    reason: outcome.reason,
    ...(outcome.delayUntil === undefined ? {} : { delayUntil: outcome.delayUntil }),
  };
}

function allow(): RuleDecision {
  return { action: 'ALLOW', rule: 'engine', reason: 'no rule objected' };
}
