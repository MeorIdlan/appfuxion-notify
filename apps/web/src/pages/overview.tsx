import { CHANNEL_LABELS, CHANNELS, type Channel } from '@appfuxion/shared';
import { Link } from 'react-router';

import { Icon, type IconName } from '@/components/Icon';
import { StatusPill } from '@/components/StatusPill';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useServiceHealth } from '@/hooks/useServiceHealth';

const CHANNEL_ICONS: Record<Channel, IconName> = {
  EMAIL: 'mail',
  SMS: 'message',
  PUSH: 'bell',
};

function formatUptime(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${String(hours)}h ${String(minutes)}m`;
  }

  if (minutes > 0) {
    return `${String(minutes)}m ${String(seconds)}s`;
  }

  return `${String(seconds)}s`;
}

export function OverviewPage() {
  const { health, refresh } = useServiceHealth();

  const healthTone =
    health.status === 'ok' ? 'success' : health.status === 'error' ? 'danger' : 'neutral';
  const healthLabel =
    health.status === 'ok' ? 'Reachable' : health.status === 'error' ? 'Unreachable' : 'Checking';

  return (
    <div className="mx-auto w-full max-w-page">
      <p className="text-caption font-medium uppercase text-ink-subtle">Multi-channel campaigns</p>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-title text-ink">Operations overview</h1>
        <Button asChild>
          <Link to="/campaigns/new">
            <Icon name="plus" size="sm" />
            New campaign
          </Link>
        </Button>
      </div>
      <p className="mt-2 max-w-prose text-body text-ink-muted">
        Send and monitor email, SMS and push notifications for every tenant from one place.
      </p>

      <div className="mt-8 grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <div>
              <CardTitle>API connectivity</CardTitle>
              <CardDescription>Campaign Service API</CardDescription>
            </div>
            <StatusPill tone={healthTone}>{healthLabel}</StatusPill>
          </CardHeader>
          <CardContent>
            <div aria-live="polite">
              {health.status === 'loading' && (
                <p className="text-body text-ink-muted">Checking the API health endpoint.</p>
              )}

              {health.status === 'ok' && (
                <p className="text-body text-ink">
                  Responding normally. Uptime {formatUptime(health.uptimeSeconds)}.
                </p>
              )}

              {health.status === 'error' && (
                <p className="text-body text-ink">
                  Could not reach the API: <span className="text-ink-muted">{health.message}</span>.
                </p>
              )}
            </div>

            <Button variant="outline" className="mt-5" onClick={refresh}>
              <Icon name="refresh" size="sm" />
              Check again
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <div>
              <CardTitle>Channels</CardTitle>
              <CardDescription>Providers run in simulation</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border">
              {CHANNELS.map((channel) => (
                <li
                  key={channel}
                  className="flex min-h-11 items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <span className="flex items-center gap-2.5 text-body-strong text-ink">
                    <Icon name={CHANNEL_ICONS[channel]} />
                    {CHANNEL_LABELS[channel]}
                  </span>
                  <StatusPill tone="info">Simulated</StatusPill>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
