import type { NotificationStatus } from '@appfuxion/shared';

import type { Observation } from '@/hooks/useCampaign';
import { formatCount } from '@/lib/format';

const STATUS_LABELS: Record<NotificationStatus, string> = {
  SENT: 'Sent',
  FAILED: 'Failed',
  PENDING: 'Pending',
  PROCESSING: 'Processing',
  DELAYED: 'Delayed',
  SKIPPED: 'Skipped',
  DISCARDED: 'Discarded',
};

const STATUS_COLOURS: Record<NotificationStatus, string> = {
  SENT: 'var(--success)',
  FAILED: 'var(--danger)',
  PENDING: 'var(--info)',
  PROCESSING: 'var(--accent)',
  DELAYED: 'var(--warning)',
  SKIPPED: 'var(--ink-subtle)',
  DISCARDED: 'var(--ink-muted)',
};

/**
 * Throughput as the screen observed it. The API reports one number per request, so a series
 * only exists if it is collected here — the caption says so rather than implying history.
 */
export function ThroughputChart({ observations }: { observations: Observation[] }) {
  const values = observations.map((observation) => observation.throughputPerMinute);
  const peak = values.length === 0 ? 0 : Math.max(...values);
  const latest = values.length === 0 ? 0 : (values[values.length - 1] ?? 0);
  const height = 96;
  const width = 320;
  // A fixed slot count keeps one sample a thin bar at the left instead of a block across the
  // chart; bars only get narrower once the window is full.
  const slots = Math.max(values.length, 24);
  const slot = width / slots;
  const barWidth = Math.max(slot * 0.6, 2);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-body-strong text-ink">
          {formatCount(latest)} <span className="text-caption text-ink-muted">msg/min now</span>
        </p>
        <p className="text-caption text-ink-muted">peak {formatCount(peak)}</p>
      </div>

      <svg
        viewBox={`0 0 ${String(width)} ${String(height)}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Throughput per minute, ${String(values.length)} observations, peak ${String(peak)}, latest ${String(latest)}`}
        className="h-24 w-full rounded-md bg-surface-sunken"
      >
        {peak === 0 && (
          <line
            x1="0"
            x2={width}
            y1={height - 1}
            y2={height - 1}
            stroke="var(--border-strong)"
            strokeWidth="1"
          />
        )}

        {values.map((value, index) => {
          const barHeight = peak === 0 ? 0 : Math.max((value / peak) * (height - 8), 1);

          return (
            <rect
              key={observations[index]?.at ?? index}
              x={index * slot + (slot - barWidth) / 2}
              y={height - barHeight}
              width={barWidth}
              height={barHeight}
              fill="var(--accent)"
              rx="1"
            />
          );
        })}
      </svg>

      <p className="text-caption text-ink-subtle">
        {values.length < 2
          ? 'The chart fills as this screen refreshes; one sample so far.'
          : `Observed here over ${String(values.length)} refreshes, not the campaign's whole history.`}
      </p>
    </div>
  );
}

/** Every notification status in one bar, with the counts and shares beside it. */
export function StatusBreakdown({ counts }: { counts: Record<NotificationStatus, number> }) {
  const entries = (Object.keys(counts) as NotificationStatus[]).map((status) => ({
    status,
    count: counts[status],
  }));
  const total = entries.reduce((sum, entry) => sum + entry.count, 0);
  const present = entries.filter((entry) => entry.count > 0);

  return (
    <div className="flex flex-col gap-3">
      <div
        className="flex h-3 w-full overflow-hidden rounded-full bg-surface-sunken"
        role="img"
        aria-label={
          total === 0
            ? 'No notifications yet'
            : present
                .map((entry) => `${STATUS_LABELS[entry.status]} ${String(entry.count)}`)
                .join(', ')
        }
      >
        {present.map((entry) => (
          <span
            key={entry.status}
            style={{
              width: `${String((entry.count / total) * 100)}%`,
              backgroundColor: STATUS_COLOURS[entry.status],
            }}
          />
        ))}
      </div>

      <ul className="flex flex-col gap-1">
        {entries.map((entry) => (
          <li key={entry.status} className="flex items-center justify-between gap-2 text-body">
            <span className="flex items-center gap-2 text-ink">
              <span
                aria-hidden="true"
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: STATUS_COLOURS[entry.status] }}
              />
              {STATUS_LABELS[entry.status]}
            </span>
            <span className="tabular-nums text-ink-muted">
              {formatCount(entry.count)}
              <span className="ml-3 inline-block w-14 text-right text-caption text-ink-subtle">
                {total === 0 ? '0%' : `${((entry.count / total) * 100).toFixed(1)}%`}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
