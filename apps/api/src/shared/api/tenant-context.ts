import {
  BadRequestException,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
  NotFoundException,
  type CanActivate,
} from '@nestjs/common';
import type { Request } from 'express';

import { TenantDirectory } from '../application/tenant-directory.js';
import { TenantId } from '../domain/tenant-id.js';

export interface RequestWithTenant extends Request {
  tenantId?: TenantId;
}

/** The tenant resolved for this request; never read from a body or a query. */
export const Tenant = createParamDecorator(
  (_data: unknown, context: ExecutionContext): TenantId => {
    const tenantId = context.switchToHttp().getRequest<RequestWithTenant>().tenantId;

    if (tenantId === undefined) {
      throw new Error('TenantGuard must resolve a tenant before the handler runs');
    }

    return tenantId;
  },
);

/**
 * Resolves `x-tenant-id` (a tenant id or slug) into the request context before the
 * handler runs. This header is the interim seam: the OIDC tenant claim replaces it, and
 * every handler already receives the tenant from the context rather than from input.
 */
@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly tenants: TenantDirectory) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithTenant>();
    const header = request.headers['x-tenant-id'];
    const identifier = (Array.isArray(header) ? header[0] : header)?.trim();

    if (identifier === undefined || identifier.length === 0) {
      throw new BadRequestException('x-tenant-id header is required');
    }

    const tenantId = await this.tenants.findByIdentifier(identifier);

    if (tenantId === null) {
      throw new NotFoundException(`tenant ${identifier} not found`);
    }

    request.tenantId = tenantId;
    return true;
  }
}
