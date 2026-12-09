import { Injectable } from '@nestjs/common';
import type { Channel } from '@appfuxion/shared';

import type { TenantId } from '../../shared/domain/tenant-id.js';
import type { SuppressionEntry, SuppressionInput } from './suppression.store.js';
import { SuppressionStore } from './suppression.store.js';

/** The tenant's opt-out list (FR-25): list it, add to it, remove from it. */
@Injectable()
export class Suppressions {
  constructor(private readonly store: SuppressionStore) {}

  list(tenantId: TenantId, channel?: Channel): Promise<SuppressionEntry[]> {
    return this.store.list(tenantId.value, channel);
  }

  add(tenantId: TenantId, input: SuppressionInput): Promise<SuppressionEntry> {
    return this.store.add(tenantId.value, input);
  }

  remove(tenantId: TenantId, id: string): Promise<boolean> {
    return this.store.remove(tenantId.value, id);
  }
}
