import { randomUUID } from 'node:crypto';

import {
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';

import type { CampaignDetails } from '../application/campaign-metrics.js';
import type { CampaignPage } from '../application/campaign-page.js';
import { CreateCampaign } from '../application/create-campaign.js';
import { GetCampaign } from '../application/get-campaign.js';
import { ListCampaigns } from '../application/list-campaigns.js';
import {
  RetryCampaignFailuresService,
  type RetryCampaignFailuresResult,
} from '../application/retry-campaign-failures.js';
import type { CampaignSnapshot } from '../domain/campaign.js';
import { TenantId } from '../../shared/domain/tenant-id.js';
import { CampaignExceptionFilter } from './campaign-exception.filter.js';
import { readCampaignUpload } from './campaign-multipart.js';
import { parseListCampaignsQuery } from './list-campaigns-query.js';
import { Tenant, TenantGuard } from '../../shared/api/tenant-context.js';

@Controller('campaigns')
@UseGuards(TenantGuard)
@UseFilters(CampaignExceptionFilter)
export class CampaignsController {
  constructor(
    private readonly createCampaign: CreateCampaign,
    private readonly listCampaigns: ListCampaigns,
    private readonly getCampaign: GetCampaign,
    private readonly retryCampaignFailures: RetryCampaignFailuresService,
  ) {}

  /** One tenant's campaigns, filtered and paginated (FR-8). */
  @Get()
  async list(
    @Tenant() tenantId: TenantId,
    @Query() query: Record<string, unknown>,
  ): Promise<CampaignPage> {
    return this.listCampaigns.execute({ tenantId, ...parseListCampaignsQuery(query) });
  }

  /** One campaign plus its operational metrics (FR-9). Another tenant's id is a 404. */
  @Get(':id')
  async detail(@Tenant() tenantId: TenantId, @Param('id') id: string): Promise<CampaignDetails> {
    const details = await this.getCampaign.execute({ tenantId, campaignId: id });

    if (details === null) {
      throw new NotFoundException('campaign not found');
    }

    return details;
  }

  /** Re-enqueues this campaign's failed deliveries (FR-10). */
  @Post(':id/retry-failures')
  @HttpCode(HttpStatus.ACCEPTED)
  async retryFailures(
    @Tenant() tenantId: TenantId,
    @Param('id') id: string,
  ): Promise<RetryCampaignFailuresResult> {
    const result = await this.retryCampaignFailures.execute({ tenantId, campaignId: id });

    if (result === null) {
      throw new NotFoundException('campaign not found');
    }

    return result;
  }

  /**
   * 202 as soon as every row is stored and a job exists for each: delivery happens
   * elsewhere, so the caller is told "accepted", never "sent" (FR-7).
   */
  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  async create(
    @Tenant() tenantId: TenantId,
    @Req() request: Request,
    @Headers('x-correlation-id') correlationId?: string,
  ): Promise<CampaignSnapshot> {
    const upload = await readCampaignUpload(request);

    return this.createCampaign.execute({
      tenantId,
      metadata: {
        name: upload.fields.name ?? '',
        channel: upload.fields.channel ?? '',
        template: upload.fields.template ?? '',
        scheduleTime: upload.fields.scheduleTime ?? null,
        transactional: upload.fields.transactional ?? null,
      },
      csv: upload.csv,
      correlationId: correlationId?.trim() || randomUUID(),
    });
  }
}
