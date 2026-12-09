import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { RedisDedupStore } from '../src/rules/infrastructure/redis-dedup.store.js';
import { rulesConfig } from '../src/rules/rules.config.js';

const store = new RedisDedupStore(rulesConfig({ REDIS_URL: process.env.REDIS_URL }));

function key(): string {
  return `notify:dedup:test-${randomUUID()}`;
}

beforeAll(async () => {
  // One claim proves the connection; the store fails loudly rather than silently.
  expect(await store.claim(key(), 'warm-up', 1_000)).toBe(true);
});

afterAll(async () => {
  await store.close();
});

describe('RedisDedupStore', () => {
  it('records the first claim and refuses a second job with the same key', async () => {
    const dedup = key();

    expect(await store.claim(dedup, 'job-1', 60_000)).toBe(true);
    expect(await store.claim(dedup, 'job-2', 60_000)).toBe(false);
  });

  it('lets the same job try again', async () => {
    const dedup = key();

    expect(await store.claim(dedup, 'job-1', 60_000)).toBe(true);
    expect(await store.claim(dedup, 'job-1', 60_000)).toBe(true);
  });

  it('forgets the message after its window', async () => {
    const dedup = key();

    expect(await store.claim(dedup, 'job-1', 50)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 120));

    expect(await store.claim(dedup, 'job-2', 50)).toBe(true);
  });

  it('keeps different messages independent', async () => {
    const first = key();
    const second = key();

    expect(await store.claim(first, 'job-1', 60_000)).toBe(true);
    expect(await store.claim(second, 'job-2', 60_000)).toBe(true);
  });
});
