import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';

import { RULES_CONFIG, type RulesConfig } from '../rules.config.js';
import { DedupStore } from '../application/dedup.store.js';

/**
 * One Lua script makes "is this a duplicate?" and "record it" a single atomic step: two
 * workers racing on identical messages cannot both read an empty key. The value is the job
 * id, so a retry of the same job passes; any other job inside the window is a duplicate.
 */
const CLAIM = `
local existing = redis.call('GET', KEYS[1])
if existing == false then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return 1
end
if existing == ARGV[1] then
  return 1
end
return 0
`;

@Injectable()
export class RedisDedupStore extends DedupStore implements OnModuleDestroy {
  private clientPromise: Promise<Redis> | null = null;

  constructor(@Inject(RULES_CONFIG) private readonly config: RulesConfig) {
    super();
  }

  override async claim(key: string, jobId: string, ttlMs: number): Promise<boolean> {
    const client = await this.client();
    const result = await client.eval(CLAIM, 1, key, jobId, ttlMs);

    return Number(result) === 1;
  }

  async onModuleDestroy(): Promise<void> {
    await this.close();
  }

  override async close(): Promise<void> {
    const pending = this.clientPromise;
    this.clientPromise = null;

    if (pending !== null) {
      const client = await pending.catch(() => null);

      if (client !== null) {
        client.disconnect();
      }
    }
  }

  private async client(): Promise<Redis> {
    if (this.clientPromise === null) {
      const client = new Redis(this.config.redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
      });

      this.clientPromise = client
        .connect()
        .then(() => client)
        .catch((error: unknown) => {
          this.clientPromise = null;
          client.disconnect();
          throw error;
        });
    }

    return this.clientPromise;
  }
}
