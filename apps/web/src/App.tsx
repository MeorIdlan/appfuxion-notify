import { CHANNEL_LABELS, CHANNELS, type Channel } from '@appfuxion/shared';

import { Icon, IconSprite, type IconName } from './components/Icon';
import { StatusPill } from './components/StatusPill';
import { useServiceHealth } from './hooks/useServiceHealth';
import { THEMES, useTheme, type ThemePreference } from './hooks/useTheme';

const CHANNEL_ICONS: Record<Channel, IconName> = {
  EMAIL: 'mail',
  SMS: 'message',
  PUSH: 'bell',
};

const THEME_LABELS: Record<ThemePreference, string> = {
  system: 'System',
  light: 'Light',
  dark: 'Dark',
};

function formatUptime(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${seconds}s`;
  }
  return `${seconds}s`;
}

export function App() {
  const { health, refresh } = useServiceHealth();
  const { preference, setPreference } = useTheme();

  const healthTone =
    health.status === 'ok' ? 'success' : health.status === 'error' ? 'danger' : 'neutral';
  const healthLabel =
    health.status === 'ok' ? 'Reachable' : health.status === 'error' ? 'Unreachable' : 'Checking';

  return (
    <div className="flex min-h-dvh flex-col bg-surface text-ink">
      <IconSprite />
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <header className="border-b border-border bg-surface-raised">
        <div className="mx-auto flex w-full max-w-page items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <span className="flex size-9 items-center justify-center rounded-md bg-accent text-accent-ink">
              <Icon name="logo" />
            </span>
            <div className="leading-tight">
              <p className="text-body-strong">Appfuxion Notify</p>
              <p className="text-caption text-ink-muted">Operations</p>
            </div>
          </div>

          <label className="flex items-center gap-2 text-caption text-ink-muted">
            <span className="hidden sm:inline">Theme</span>
            <select
              aria-label="Theme"
              className="min-h-11 rounded-md border border-border bg-surface px-2 text-body text-ink"
              value={preference}
              onChange={(event) => {
                setPreference(event.target.value as ThemePreference);
              }}
            >
              {THEMES.map((theme) => (
                <option key={theme} value={theme}>
                  {THEME_LABELS[theme]}
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>

      <main id="main" className="mx-auto w-full max-w-page flex-1 px-4 py-8 sm:px-6 lg:py-12">
        <p className="text-caption font-medium uppercase text-ink-subtle">
          Multi-channel campaigns
        </p>
        <h1 className="mt-1 text-title text-ink">Operations overview</h1>
        <p className="mt-2 max-w-prose text-body text-ink-muted">
          Send and monitor email, SMS and push notifications for every tenant from one place.
        </p>

        <div className="mt-8 grid gap-4 md:grid-cols-2">
          <section
            aria-labelledby="api-heading"
            className="rounded-lg border border-border bg-surface-raised p-5 shadow-raised sm:p-6"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="api-heading" className="text-heading text-ink">
                  API connectivity
                </h2>
                <p className="mt-1 text-caption text-ink-muted">Campaign Service API</p>
              </div>
              <StatusPill tone={healthTone}>{healthLabel}</StatusPill>
            </div>

            <div className="mt-5" aria-live="polite">
              {health.status === 'loading' && (
                <p className="text-body text-ink-muted">Checking the API health endpoint…</p>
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

            <button
              type="button"
              onClick={refresh}
              className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-md border border-border bg-surface px-3 text-body-strong text-ink hover:bg-surface-sunken active:bg-surface-sunken"
            >
              <Icon name="refresh" size="sm" />
              Check again
            </button>
          </section>

          <section
            aria-labelledby="channels-heading"
            className="rounded-lg border border-border bg-surface-raised p-5 shadow-raised sm:p-6"
          >
            <h2 id="channels-heading" className="text-heading text-ink">
              Channels
            </h2>
            <p className="mt-1 text-caption text-ink-muted">Providers run in simulation</p>

            <ul className="mt-5 divide-y divide-border">
              {CHANNELS.map((channel) => (
                <li
                  key={channel}
                  className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <span className="flex items-center gap-2.5 text-body-strong text-ink">
                    <Icon name={CHANNEL_ICONS[channel]} />
                    {CHANNEL_LABELS[channel]}
                  </span>
                  <StatusPill tone="info">Simulated</StatusPill>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </main>

      <footer className="border-t border-border bg-surface">
        <div className="mx-auto flex w-full max-w-page flex-wrap items-center justify-between gap-2 px-4 py-4 text-caption text-ink-subtle sm:px-6">
          <span>Appfuxion Notify</span>
          <span>Built for operations teams</span>
        </div>
      </footer>
    </div>
  );
}
