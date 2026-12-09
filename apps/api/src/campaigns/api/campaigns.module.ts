import { Module } from '@nestjs/common';

import { CreateCampaign } from '../application/create-campaign.js';
import { GetCampaign } from '../application/get-campaign.js';
import { ListCampaigns } from '../application/list-campaigns.js';
import { RetryCampaignFailuresService } from '../application/retry-campaign-failures.js';
import { CampaignRepository } from '../application/ports.js';
import { TenantDirectory } from '../../shared/application/tenant-directory.js';
import { RulesModule } from '../../rules/rules.module.js';
import { CampaignsController } from './campaigns.controller.js';
import { TenantGuard } from '../../shared/api/tenant-context.js';
import { CsvRecipientParser } from '../infrastructure/csv-recipient-parser.js';
import { PrismaCampaignRepository } from '../infrastructure/prisma-campaign.repository.js';
import { PrismaTenantDirectory } from '../../shared/infrastructure/prisma-tenant.directory.js';

@Module({
  imports: [RulesModule],
  controllers: [CampaignsController],
  providers: [
    CreateCampaign,
    ListCampaigns,
    GetCampaign,
    RetryCampaignFailuresService,
    CsvRecipientParser,
    TenantGuard,
    { provide: CampaignRepository, useClass: PrismaCampaignRepository },
    { provide: TenantDirectory, useClass: PrismaTenantDirectory },
  ],
})
export class CampaignsModule {}
