import { CAMPAIGN_STATUSES, CHANNELS, type Channel, type CampaignStatus } from '@appfuxion/shared';

import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  type CampaignPageQuery,
} from '../application/campaign-page.js';
import { DomainValidationError } from '../../shared/domain/errors.js';

export type ListCampaignsQuery = Omit<CampaignPageQuery, 'tenantId'>;

const MAX_SEARCH_LENGTH = 120;

/**
 * Turns the query string into a validated page query. Defaults are the dashboard's own:
 * newest first, twenty rows, first page. A page size above the cap is clamped, because a
 * caller asking for more than the maximum wants the maximum, not an error.
 */
export function parseListCampaignsQuery(raw: Record<string, unknown>): ListCampaignsQuery {
  return {
    page: positiveInteger(raw.page, 'page', 1),
    pageSize: Math.min(positiveInteger(raw.pageSize, 'pageSize', DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE),
    status: optionalEnum<CampaignStatus>(raw.status, 'status', CAMPAIGN_STATUSES),
    channel: optionalEnum<Channel>(raw.channel, 'channel', CHANNELS),
    search: optionalSearch(raw.search),
    order: parseOrder(raw.order),
  };
}

function positiveInteger(value: unknown, field: string, fallback: number): number {
  if (value === undefined || value === '') {
    return fallback;
  }

  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : Number.NaN;

  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new DomainValidationError(field, 'must be a positive integer');
  }

  return parsed;
}

function optionalEnum<T extends string>(
  value: unknown,
  field: string,
  allowed: readonly T[],
): T | undefined {
  if (value === undefined || value === '') {
    return undefined;
  }

  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw new DomainValidationError(field, `must be one of ${allowed.join(', ')}`);
  }

  return value as T;
}

function optionalSearch(value: unknown): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== 'string') {
    throw new DomainValidationError('search', 'must be a single value');
  }

  const trimmed = value.trim();

  if (trimmed.length === 0) {
    return undefined;
  }

  if (trimmed.length > MAX_SEARCH_LENGTH) {
    throw new DomainValidationError('search', `must be at most ${MAX_SEARCH_LENGTH} characters`);
  }

  return trimmed;
}

function parseOrder(value: unknown): 'asc' | 'desc' {
  if (value === undefined || value === '') {
    return 'desc';
  }

  if (value !== 'asc' && value !== 'desc') {
    throw new DomainValidationError('order', 'must be asc or desc');
  }

  return value;
}
