import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../generated/prisma/client.js';
import { databaseUrl } from './database-url.js';

/**
 * Prisma 7 client backed by the node-postgres driver adapter. It connects lazily:
 * the API must start even when Postgres is down, so `/health` stays a liveness
 * probe and `/health/ready` is the one that fails until the database answers.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    super({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /** Readiness probe used by `/health/ready`; never throws. */
  async isReady(): Promise<boolean> {
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch (error) {
      this.logger.warn(`Readiness check failed: ${String(error)}`);
      return false;
    }
  }
}
