import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { TenantGuard, Tenant } from '../../shared/api/tenant-context.js';
import type { TenantId } from '../../shared/domain/tenant-id.js';
import type { SuppressionEntry } from '../application/suppression.store.js';
import { Suppressions } from '../application/suppressions.js';
import { parseChannelFilter, parseSuppression } from './suppression-input.js';

/**
 * The tenant's opt-out list (FR-25). A tenant manages its own list; every route resolves the
 * tenant from the request, never from the body, and another tenant's entry is a 404.
 */
@Controller('suppressions')
@UseGuards(TenantGuard)
export class SuppressionsController {
  constructor(private readonly suppressions: Suppressions) {}

  @Get()
  list(
    @Tenant() tenantId: TenantId,
    @Query('channel') channel?: string,
  ): Promise<SuppressionEntry[]> {
    return this.suppressions.list(tenantId, parseChannelFilter(channel));
  }

  /** Idempotent: opting the same address out twice keeps one row and the newest reason. */
  @Post()
  @HttpCode(HttpStatus.CREATED)
  add(@Tenant() tenantId: TenantId, @Body() body: unknown): Promise<SuppressionEntry> {
    return this.suppressions.add(tenantId, parseSuppression(body));
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Tenant() tenantId: TenantId, @Param('id') id: string): Promise<void> {
    const removed = await this.suppressions.remove(tenantId, id);

    if (!removed) {
      throw new NotFoundException('suppression not found');
    }
  }
}
