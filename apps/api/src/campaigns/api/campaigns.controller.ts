import { randomUUID } from 'node:crypto';

import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';

import { CreateCampaign } from '../application/create-campaign.js';
import { CampaignSnapshot } from '../domain/campaign.js';
import { TenantId } from '../domain/tenant-id.js';
import { CampaignExceptionFilter } from './campaign-exception.filter.js';
import { readCampaignUpload } from './campaign-multipart.js';
import { Tenant, TenantGuard } from './tenant-context.js';

@Controller('campaigns')
@UseGuards(TenantGuard)
@UseFilters(CampaignExceptionFilter)
export class CampaignsController {
  constructor(private readonly createCampaign: CreateCampaign) {}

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
      },
      csv: upload.csv,
      correlationId: correlationId?.trim() || randomUUID(),
    });
  }
}
