import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../database/prisma.service.js';
import { TenantDirectory } from '../application/tenant-directory.js';
import { TenantId } from '../domain/tenant-id.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Resolves the tenant a request acts for. The identifier may be an id or a slug because
 * the dashboard knows slugs and integrations know ids; either way the row must exist.
 */
@Injectable()
export class PrismaTenantDirectory extends TenantDirectory {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async findByIdentifier(identifier: string): Promise<TenantId | null> {
    const value = identifier.trim();
    const tenant = await this.prisma.tenant.findUnique({
      where: UUID.test(value) ? { id: value.toLowerCase() } : { slug: value },
      select: { id: true },
    });

    return tenant === null ? null : TenantId.create(tenant.id);
  }

  async findTimezone(tenantId: TenantId): Promise<string | null> {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId.value },
      select: { timezone: true },
    });

    return tenant?.timezone.trim() || null;
  }
}
