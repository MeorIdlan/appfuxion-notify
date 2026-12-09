import { CAMPAIGN_STATUSES, CHANNEL_LABELS, CHANNELS } from '@appfuxion/shared';
import type { CampaignStatus, Channel } from '@appfuxion/shared';
import { useState } from 'react';
import { Link } from 'react-router';

import { CampaignStatusPill } from '@/components/CampaignStatusPill';
import { Icon, type IconName } from '@/components/Icon';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from '@/components/ui/pagination';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { CAMPAIGNS_PAGE_SIZE, useCampaigns, type CampaignListParams } from '@/hooks/useCampaigns';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { formatAge, formatCount, formatDateTime, shortId } from '@/lib/format';
import { useTenant } from '@/lib/tenant';

const CHANNEL_ICONS: Record<Channel, IconName> = {
  EMAIL: 'mail',
  SMS: 'message',
  PUSH: 'bell',
};

const STATUS_FILTERS: Record<CampaignStatus, string> = {
  SCHEDULED: 'Scheduled',
  RUNNING: 'Running',
  COMPLETED: 'Completed',
  FAILED: 'Failed',
};

const ALL = 'all';

/** A short window of page numbers with an ellipsis where the list is longer. */
function pageWindow(current: number, total: number): (number | 'gap')[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, index) => index + 1);
  }

  const pages = new Set<number>([1, total, current, current - 1, current + 1]);
  const sorted = [...pages].filter((page) => page >= 1 && page <= total).sort((a, b) => a - b);
  const result: (number | 'gap')[] = [];

  let previous = 0;
  for (const page of sorted) {
    if (page - previous > 1) {
      result.push('gap');
    }
    result.push(page);
    previous = page;
  }

  return result;
}

export function CampaignsPage() {
  const { tenantId } = useTenant();
  const [searchDraft, setSearchDraft] = useState('');
  const search = useDebouncedValue(searchDraft, 300);
  const [channel, setChannel] = useState<Channel | ''>('');
  const [status, setStatus] = useState<CampaignStatus | ''>('');
  const [page, setPage] = useState(1);

  const params: CampaignListParams = { search, channel, status, page };
  const query = useCampaigns(params);

  const data = query.data;
  const pageSize = data?.pageSize ?? CAMPAIGNS_PAGE_SIZE;
  const total = data?.total ?? 0;
  const totalPages = Math.max(1, data?.totalPages ?? 1);
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  const filtered = search.trim().length > 0 || channel !== '' || status !== '';

  if (tenantId.length === 0) {
    return (
      <div className="mx-auto w-full max-w-page">
        <p className="text-caption font-medium uppercase text-ink-subtle">Campaigns</p>
        <h1 className="mt-1 text-title text-ink">Set a tenant first</h1>
        <p className="mt-2 max-w-prose text-body text-ink-muted">
          Every campaign belongs to a tenant, and the API scopes this list by the one in the header.
          Enter an id or slug there and the list appears.
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-wide">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-caption font-medium uppercase text-ink-subtle">Campaigns</p>
          <h1 className="mt-1 text-title text-ink">Campaigns</h1>
          <p className="mt-1 text-body text-ink-muted">
            Newest first. Counters update on their own while a campaign is running.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <span
            className="text-caption text-ink-muted"
            aria-live="polite"
            data-testid="campaigns-updated"
          >
            {query.isFetching
              ? 'Updating…'
              : query.dataUpdatedAt > 0
                ? `Updated ${formatAge(query.dataUpdatedAt)}`
                : ''}
          </span>
          <Button asChild>
            <Link to="/campaigns/new">
              <Icon name="plus" size="sm" />
              New campaign
            </Link>
          </Button>
        </div>
      </div>

      <Card className="mt-6 overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <div className="relative w-full min-w-0 basis-full sm:max-w-72 sm:basis-auto">
            <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-subtle">
              <Icon name="search" size="sm" />
            </span>
            <input
              type="search"
              value={searchDraft}
              onChange={(event) => {
                setSearchDraft(event.target.value);
                setPage(1);
              }}
              placeholder="Search name or ID"
              aria-label="Search campaigns"
              className="h-11 w-full rounded-md border border-border-strong bg-surface-raised pr-3 pl-9 text-body text-ink placeholder:text-ink-subtle hover:border-ink-muted"
            />
          </div>

          <label className="sr-only" htmlFor="campaign-channel-filter">
            Channel
          </label>
          <select
            id="campaign-channel-filter"
            value={channel}
            onChange={(event) => {
              setChannel(event.target.value as Channel | '');
              setPage(1);
            }}
            className="h-11 rounded-md border border-border-strong bg-surface-raised px-2 text-body text-ink hover:border-ink-muted"
          >
            <option value={ALL}>All channels</option>
            {CHANNELS.map((option) => (
              <option key={option} value={option}>
                {CHANNEL_LABELS[option]}
              </option>
            ))}
          </select>

          <label className="sr-only" htmlFor="campaign-status-filter">
            Status
          </label>
          <select
            id="campaign-status-filter"
            value={status}
            onChange={(event) => {
              setStatus(event.target.value as CampaignStatus | '');
              setPage(1);
            }}
            className="h-11 rounded-md border border-border-strong bg-surface-raised px-2 text-body text-ink hover:border-ink-muted"
          >
            <option value={ALL}>All statuses</option>
            {CAMPAIGN_STATUSES.map((option) => (
              <option key={option} value={option}>
                {STATUS_FILTERS[option]}
              </option>
            ))}
          </select>

          {filtered && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSearchDraft('');
                setChannel('');
                setStatus('');
                setPage(1);
              }}
            >
              Clear
            </Button>
          )}
        </div>

        {query.isError && (
          <div className="p-3">
            <Alert tone="danger">
              <AlertTitle>The campaign list could not be loaded</AlertTitle>
              <AlertDescription>
                {query.error instanceof Error ? query.error.message : 'The request failed.'}
                <div className="mt-2">
                  <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
                    <Icon name="refresh" size="sm" />
                    Try again
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          </div>
        )}

        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Campaign</TableHead>
              <TableHead>Tenant</TableHead>
              <TableHead>Channel</TableHead>
              <TableHead className="text-right">Recipients</TableHead>
              <TableHead className="text-right">Sent</TableHead>
              <TableHead className="text-right">Failed</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {query.isPending &&
              Array.from({ length: 5 }, (_, index) => (
                <TableRow key={`skeleton-${String(index)}`}>
                  {Array.from({ length: 8 }, (_, cell) => (
                    <TableCell key={`skeleton-cell-${String(cell)}`}>
                      <Skeleton className="h-4 w-20" />
                    </TableCell>
                  ))}
                </TableRow>
              ))}

            {query.isSuccess && data?.data.length === 0 && (
              <TableRow className="hover:bg-surface-raised">
                <TableCell colSpan={8} className="py-10">
                  <div className="flex flex-col items-center gap-2 text-center">
                    <span className="flex size-11 items-center justify-center rounded-full bg-surface-sunken text-ink-muted">
                      <Icon name="send" />
                    </span>
                    <p className="text-body-strong text-ink">
                      {filtered ? 'No campaigns match these filters' : 'No campaigns yet'}
                    </p>
                    <p className="max-w-prose text-body text-ink-muted">
                      {filtered
                        ? 'Clear the search and the filters to see the whole list.'
                        : 'Create the first campaign for this tenant and its progress appears here.'}
                    </p>
                    {!filtered && (
                      <Button asChild variant="outline" className="mt-2">
                        <Link to="/campaigns/new">New campaign</Link>
                      </Button>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            )}

            {data?.data.map((campaign) => (
              <TableRow key={campaign.id}>
                <TableCell>
                  <Link
                    to={`/campaigns/${campaign.id}`}
                    className="block max-w-64 truncate text-body-strong text-ink no-underline hover:text-accent hover:underline"
                  >
                    {campaign.name}
                  </Link>
                  <span className="font-mono text-caption text-ink-subtle" title={campaign.id}>
                    {shortId(campaign.id)}
                  </span>
                </TableCell>
                <TableCell className="max-w-40 truncate font-mono text-caption text-ink-muted">
                  {tenantId}
                </TableCell>
                <TableCell>
                  <span className="flex items-center gap-2 whitespace-nowrap text-ink">
                    <Icon name={CHANNEL_ICONS[campaign.channel]} size="sm" />
                    {CHANNEL_LABELS[campaign.channel]}
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCount(campaign.totalRecipients)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {formatCount(campaign.sentCount)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  <span className={campaign.failedCount > 0 ? 'text-danger' : undefined}>
                    {formatCount(campaign.failedCount)}
                  </span>
                </TableCell>
                <TableCell>
                  <CampaignStatusPill status={campaign.status} />
                </TableCell>
                <TableCell className="whitespace-nowrap text-ink-muted">
                  {formatDateTime(campaign.createdAt)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border p-3">
          <p className="text-caption text-ink-muted" aria-live="polite">
            {total === 0
              ? 'No campaigns'
              : `${formatCount(from)}–${formatCount(to)} of ${formatCount(total)}`}
          </p>

          <Pagination className="w-auto">
            <PaginationContent>
              <PaginationItem>
                <PaginationPrevious
                  disabled={page <= 1 || query.isPending}
                  onClick={() => {
                    setPage((current) => Math.max(1, current - 1));
                  }}
                />
              </PaginationItem>

              {pageWindow(page, totalPages).map((entry, index) =>
                entry === 'gap' ? (
                  <PaginationItem key={`gap-${String(index)}`}>
                    <PaginationEllipsis />
                  </PaginationItem>
                ) : (
                  <PaginationItem key={entry}>
                    <PaginationLink
                      isActive={entry === page}
                      aria-label={`Page ${String(entry)}`}
                      onClick={() => {
                        setPage(entry);
                      }}
                    >
                      {entry}
                    </PaginationLink>
                  </PaginationItem>
                ),
              )}

              <PaginationItem>
                <PaginationNext
                  disabled={page >= totalPages || query.isPending}
                  onClick={() => {
                    setPage((current) => Math.min(totalPages, current + 1));
                  }}
                />
              </PaginationItem>
            </PaginationContent>
          </Pagination>
        </div>
      </Card>
    </div>
  );
}
