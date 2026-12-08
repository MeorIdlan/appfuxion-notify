import { Injectable } from '@nestjs/common';

import type { CampaignPage, CampaignPageQuery, CampaignPageResult } from './campaign-page.js';
import { CampaignRepository } from './ports.js';

/**
 * The tenant-facing campaign list (FR-8): one tenant's campaigns, filtered, newest
 * first, with the page envelope the dashboard needs to render pagination without a
 * second call.
 */
@Injectable()
export class ListCampaigns {
  constructor(private readonly campaigns: CampaignRepository) {}

  async execute(query: CampaignPageQuery): Promise<CampaignPage> {
    const result: CampaignPageResult = await this.campaigns.findPage(query);

    return {
      data: result.items,
      page: query.page,
      pageSize: query.pageSize,
      total: result.total,
      totalPages: Math.ceil(result.total / query.pageSize),
    };
  }
}
