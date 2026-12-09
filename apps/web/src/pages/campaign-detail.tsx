import { CHANNEL_LABELS } from '@appfuxion/shared';
import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router';

import { CampaignStatusPill } from '@/components/CampaignStatusPill';
import { StatusBreakdown, ThroughputChart } from '@/components/Charts';
import { Icon } from '@/components/Icon';
import { StateMessage } from '@/components/StateMessage';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Skeleton } from '@/components/ui/skeleton';
import { useCampaign, useObservations, useRetryFailures } from '@/hooks/useCampaign';
import { ApiError } from '@/lib/api';
import { formatCount, formatDateTime, shortId } from '@/lib/format';
import { useTenant } from '@/lib/tenant';

const CHANNEL_FALLBACK = 'Unknown channel';

function StatTile({
  label,
  value,
  note,
  children,
}: {
  label: string;
  value: string;
  note?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-border bg-surface-raised p-4 shadow-raised">
      <p className="text-caption text-ink-muted">{label}</p>
      <p className="text-title tabular-nums text-ink">{value}</p>
      {note !== undefined && <p className="text-caption text-ink-subtle">{note}</p>}
      {children}
    </div>
  );
}

export function CampaignDetailPage() {
  const { id = '' } = useParams();
  const { tenantId } = useTenant();
  const query = useCampaign(id);
  const retry = useRetryFailures(id);
  const observations = useObservations(query.data, query.dataUpdatedAt);

  if (tenantId.length === 0) {
    return (
      <div className="mx-auto w-full max-w-page">
        <p className="text-caption font-medium uppercase text-ink-subtle">Campaigns</p>
        <h1 className="mt-1 text-title text-ink">Campaign</h1>
        <StateMessage
          icon="users"
          title="Set a tenant first"
          description="A campaign belongs to a tenant, and the API scopes this page by the one in the header."
        />
      </div>
    );
  }

  if (query.isPending) {
    return (
      <div className="mx-auto flex w-full max-w-wide flex-col gap-4" aria-busy="true">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-10 w-96" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, index) => (
            <Skeleton key={index} className="h-28 w-full" />
          ))}
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (query.isError) {
    const notFound = query.error instanceof ApiError && query.error.status === 404;

    return (
      <div className="mx-auto w-full max-w-page">
        <p className="text-caption font-medium uppercase text-ink-subtle">Campaigns</p>
        <h1 className="mt-1 text-title text-ink">Campaign</h1>
        <StateMessage
          tone={notFound ? 'neutral' : 'danger'}
          icon={notFound ? 'search' : 'alert'}
          title={notFound ? 'Campaign not found' : 'The campaign could not be loaded'}
          description={
            notFound
              ? `No campaign ${id} belongs to this tenant. It may have been created for another tenant.`
              : query.error instanceof Error
                ? query.error.message
                : 'The request failed.'
          }
          action={
            <>
              {!notFound && (
                <Button variant="outline" onClick={() => void query.refetch()}>
                  <Icon name="refresh" size="sm" />
                  Try again
                </Button>
              )}
              <Button variant="outline" asChild>
                <Link to="/campaigns">
                  <Icon name="arrow-left" size="sm" />
                  Campaigns
                </Link>
              </Button>
            </>
          }
        />
      </div>
    );
  }

  const { campaign, metrics } = query.data;
  const delivered = `${(metrics.deliveryRate * 100).toFixed(1)}%`;
  const failures = metrics.statusCounts.FAILED;
  const totalFailures = metrics.errorBreakdown.reduce((sum, entry) => sum + entry.count, 0);
  const canRetry = failures > 0;

  return (
    <div className="mx-auto flex w-full max-w-wide flex-col gap-6">
      <div>
        <nav aria-label="Breadcrumb" className="text-caption text-ink-muted">
          <Link
            to="/campaigns"
            className="text-ink-muted no-underline hover:text-ink hover:underline"
          >
            Campaigns
          </Link>
          <span aria-hidden="true"> / </span>
          <span className="text-ink-subtle">{campaign.name}</span>
        </nav>

        <div className="mt-1 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-title text-ink">{campaign.name}</h1>
              <CampaignStatusPill status={campaign.status} />
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-ink-muted">
              <span>{CHANNEL_LABELS[campaign.channel] ?? CHANNEL_FALLBACK}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">{tenantId}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono" title={campaign.id}>
                {shortId(campaign.id)}
              </span>
              <span aria-hidden="true">·</span>
              <span>Created {formatDateTime(campaign.createdAt)}</span>
              {campaign.scheduleTime !== null && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Scheduled {formatDateTime(campaign.scheduleTime)}</span>
                </>
              )}
            </p>
            {metrics.estimatedFinishAt !== null && (
              <p className="mt-1 text-caption text-ink-muted">
                Estimated finish{' '}
                <time dateTime={metrics.estimatedFinishAt}>
                  {formatDateTime(metrics.estimatedFinishAt)}
                </time>{' '}
                if it has the channel to itself
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-caption text-ink-muted" aria-live="polite">
              {query.isFetching ? 'Updating…' : 'Live'}
            </span>
            <Button
              variant="outline"
              disabled={!canRetry || retry.isPending}
              onClick={() => {
                retry.mutate();
              }}
              title={canRetry ? undefined : 'No failed deliveries to retry'}
            >
              <Icon name="refresh" size="sm" />
              {retry.isPending ? 'Retrying…' : 'Retry failures'}
            </Button>
          </div>
        </div>
      </div>

      {retry.isSuccess && (
        <Alert tone="success">
          <AlertTitle>
            {formatCount(retry.data.requeued)}{' '}
            {retry.data.requeued === 1 ? 'delivery' : 'deliveries'} requeued
          </AlertTitle>
          <AlertDescription>
            The campaign is {retry.data.status.toLowerCase()} again. Delivery continues in the
            background; the counters below refresh on their own.
          </AlertDescription>
        </Alert>
      )}

      {retry.isError && (
        <Alert tone="danger">
          <AlertTitle>The failures were not requeued</AlertTitle>
          <AlertDescription>
            {retry.error instanceof Error ? retry.error.message : 'The request failed.'}
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile
          label="Delivered"
          value={delivered}
          note={`${formatCount(metrics.statusCounts.SENT)} of ${formatCount(campaign.totalRecipients)} recipients`}
        >
          <Progress
            className="mt-2"
            value={metrics.deliveryRate * 100}
            aria-label={`Delivery rate ${delivered}`}
          />
        </StatTile>
        <StatTile
          label="Throughput"
          value={`${formatCount(metrics.throughputPerMinute)}/min`}
          note="successful deliveries in the last minute"
        />
        <StatTile
          label="Failed"
          value={formatCount(failures)}
          note={failures === 0 ? 'no failed deliveries' : 'can be requeued'}
        />
        <StatTile
          label="Retry queue"
          value={formatCount(metrics.retryQueueSize)}
          note="waiting on a scheduled retry"
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>Throughput</CardTitle>
              <CardDescription>Messages per minute, sampled on this screen</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <ThroughputChart observations={observations} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Notification status</CardTitle>
              <CardDescription>Every recipient, by where it stands</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <StatusBreakdown counts={metrics.statusCounts} />
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Error breakdown</CardTitle>
            <CardDescription>
              {metrics.errorBreakdown.length === 0
                ? 'No failures recorded for this campaign'
                : 'The most common failure reasons, largest first'}
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {metrics.errorBreakdown.length === 0 ? (
            <p className="text-body text-ink-muted">
              Every delivery that has been attempted so far succeeded.
            </p>
          ) : (
            <ul className="flex flex-col gap-3">
              {metrics.errorBreakdown.map((entry) => {
                const share = totalFailures === 0 ? 0 : entry.count / totalFailures;

                return (
                  <li key={entry.reason} className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-body text-ink">{entry.reason}</span>
                      <span className="text-caption tabular-nums text-ink-muted">
                        {formatCount(entry.count)}
                        <span className="ml-2 text-ink-subtle">{(share * 100).toFixed(1)}%</span>
                      </span>
                    </div>
                    <span aria-hidden="true" className="block h-2 rounded-full bg-surface-sunken">
                      <span
                        className="block h-2 rounded-full"
                        style={{
                          width: `${String(Math.max(share * 100, 1))}%`,
                          backgroundColor: 'var(--danger)',
                        }}
                      />
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
