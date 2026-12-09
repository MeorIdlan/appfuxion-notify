import { describe, expect, it, vi } from 'vitest';

import { RuleEngine, type Rule, type RuleOutcome } from './rule.js';

interface Context {
  id: string;
}

function outcome(action: RuleOutcome['action'], reason = 'because'): RuleOutcome {
  return {
    action,
    reason,
    ...(action === 'DELAY' ? { delayUntil: new Date('2026-12-10T08:00:00Z') } : {}),
  };
}

/** A rule whose single answer is `outcomes[id]`, or null when the id is absent. */
class StubRule implements Rule<Context> {
  readonly evaluate = vi.fn(
    (context: Context): RuleOutcome | null => this.outcomes[context.id] ?? null,
  );

  constructor(
    readonly name: string,
    private readonly outcomes: Record<string, RuleOutcome> = {},
    private readonly many?: (
      contexts: readonly Context[],
    ) => Promise<readonly (RuleOutcome | null)[]>,
  ) {}

  evaluateMany?(contexts: readonly Context[]): Promise<readonly (RuleOutcome | null)[]> {
    return this.many === undefined
      ? Promise.resolve(contexts.map((context) => this.evaluate(context)))
      : this.many(contexts);
  }
}

const first = { id: 'first' };
const second = { id: 'second' };

describe('RuleEngine', () => {
  it('allows everything when it has no rules', async () => {
    const engine = new RuleEngine<Context>([]);

    await expect(engine.evaluate(first)).resolves.toEqual({
      action: 'ALLOW',
      rule: 'engine',
      reason: 'no rule objected',
    });
  });

  it('allows a context every rule is silent about', async () => {
    const engine = new RuleEngine<Context>([new StubRule('quiet')]);

    const [decision] = await engine.evaluateMany([first, second]);

    expect(decision?.action).toBe('ALLOW');
  });

  it('returns the first objection stamped with the rule that raised it', async () => {
    const engine = new RuleEngine<Context>([
      new StubRule('suppression', { [first.id]: outcome('SKIP', 'recipient opted out') }),
    ]);

    await expect(engine.evaluate(first)).resolves.toEqual({
      action: 'SKIP',
      rule: 'suppression',
      reason: 'recipient opted out',
    });
  });

  it('never lets a later rule override the first objection', async () => {
    const second_ = new StubRule('quiet-hours', { [first.id]: outcome('DELAY') });
    const engine = new RuleEngine<Context>([
      new StubRule('suppression', { [first.id]: outcome('SKIP', 'opted out') }),
      second_,
    ]);

    const decision = await engine.evaluate(first);

    expect(decision).toMatchObject({ action: 'SKIP', rule: 'suppression' });
    expect(second_.evaluate).not.toHaveBeenCalled();
  });

  it('decides each context independently', async () => {
    const engine = new RuleEngine<Context>([
      new StubRule('suppression', { [first.id]: outcome('SKIP') }),
      new StubRule('dedup', { [second.id]: outcome('DISCARD') }),
    ]);

    const decisions = await engine.evaluateMany([first, second]);

    expect(decisions.map((decision) => `${decision.rule}:${decision.action}`)).toEqual([
      'suppression:SKIP',
      'dedup:DISCARD',
    ]);
  });

  it('asks a rule once per pass when it can evaluate a whole batch', async () => {
    const many = vi.fn((contexts: readonly Context[]) =>
      Promise.resolve(contexts.map(() => null as RuleOutcome | null)),
    );
    const engine = new RuleEngine<Context>([new StubRule('suppression', {}, many)]);

    await engine.evaluateMany([first, second]);

    expect(many).toHaveBeenCalledTimes(1);
    expect(many).toHaveBeenCalledWith([first, second]);
  });

  it('refuses a batch answer that does not cover every context', async () => {
    const engine = new RuleEngine<Context>([new StubRule('broken', {}, () => Promise.resolve([]))]);

    await expect(engine.evaluateMany([first])).rejects.toThrow(/broken.*0 outcomes for 1 context/);
  });

  it('refuses a delay without a moment to resume at', async () => {
    const rule: Rule<Context> = {
      name: 'quiet-hours',
      evaluate: () => ({ action: 'DELAY', reason: 'inside the window' }),
    };
    const engine = new RuleEngine<Context>([rule]);

    await expect(engine.evaluate(first)).rejects.toThrow(/delayUntil/);
  });

  it('keeps the delay moment on the decision', async () => {
    const engine = new RuleEngine<Context>([
      new StubRule('quiet-hours', { [first.id]: outcome('DELAY') }),
    ]);

    const decision = await engine.evaluate(first);

    expect(decision).toMatchObject({
      action: 'DELAY',
      delayUntil: new Date('2026-12-10T08:00:00Z'),
    });
  });

  it('supports a synchronous rule', async () => {
    const rule: Rule<Context> = {
      name: 'sync',
      evaluate: () => outcome('REJECT', 'over quota'),
    };

    await expect(new RuleEngine<Context>([rule]).evaluate(first)).resolves.toMatchObject({
      action: 'REJECT',
      rule: 'sync',
    });
  });

  it('answers an empty batch with an empty list', async () => {
    await expect(new RuleEngine<Context>([]).evaluateMany([])).resolves.toEqual([]);
  });
});
