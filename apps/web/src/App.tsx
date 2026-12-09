import { Link, NavLink, Route, Routes } from 'react-router';

import { Icon, IconSprite } from '@/components/Icon';
import { TenantField } from '@/components/TenantField';
import { useTheme, THEMES, type ThemePreference } from '@/hooks/useTheme';
import { NewCampaignPage } from '@/pages/new-campaign';
import { CampaignsPage } from '@/pages/campaigns';
import { CampaignDetailPage } from '@/pages/campaign-detail';
import { NotFoundPage } from '@/pages/not-found';
import { OverviewPage } from '@/pages/overview';

const THEME_LABELS: Record<ThemePreference, string> = {
  system: 'System',
  light: 'Light',
  dark: 'Dark',
};

const NAV_ITEMS = [
  { to: '/', label: 'Overview', end: true },
  { to: '/campaigns', label: 'Campaigns', end: true },
  { to: '/campaigns/new', label: 'New campaign', end: false },
];

export function App() {
  const { preference, setPreference } = useTheme();

  return (
    <div className="flex min-h-dvh flex-col bg-surface text-ink">
      <IconSprite />
      <a className="skip-link" href="#main">
        Skip to content
      </a>

      <header className="border-b border-border bg-surface-raised">
        <div className="mx-auto flex w-full max-w-wide flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 sm:px-6">
          <Link to="/" className="order-1 flex items-center gap-2.5 text-ink no-underline">
            <span className="flex size-9 items-center justify-center rounded-md bg-accent text-accent-ink">
              <Icon name="logo" />
            </span>
            <span className="leading-tight">
              <span className="block text-body-strong">Notify</span>
              <span className="block text-caption text-ink-muted">Operations</span>
            </span>
          </Link>

          <label className="order-2 ml-auto flex items-center gap-2 text-caption text-ink-muted sm:order-4 sm:ml-0">
            <span className="hidden sm:inline">Theme</span>
            <select
              aria-label="Theme"
              className="min-h-11 rounded-md border border-border-strong bg-surface px-2 text-body text-ink"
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

          <nav aria-label="Main" className="order-3 w-full sm:order-2 sm:w-auto">
            <ul className="flex flex-wrap items-center gap-1">
              {NAV_ITEMS.map((item) => (
                <li key={item.to}>
                  <NavLink
                    to={item.to}
                    end={item.end}
                    className={({ isActive }) =>
                      `inline-flex min-h-11 items-center rounded-md px-3 text-body-strong no-underline transition-colors ${
                        isActive
                          ? 'bg-accent-surface text-accent'
                          : 'text-ink-muted hover:bg-surface-sunken hover:text-ink'
                      }`
                    }
                  >
                    {item.label}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>

          <div className="order-4 w-full sm:order-3 sm:ml-auto sm:w-auto">
            <TenantField />
          </div>
        </div>
      </header>

      <main id="main" className="mx-auto w-full max-w-wide flex-1 px-4 py-8 sm:px-6 lg:py-10">
        <Routes>
          <Route path="/" element={<OverviewPage />} />
          <Route path="/campaigns" element={<CampaignsPage />} />
          <Route path="/campaigns/new" element={<NewCampaignPage />} />
          <Route path="/campaigns/:id" element={<CampaignDetailPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </main>

      <footer className="border-t border-border bg-surface">
        <div className="mx-auto flex w-full max-w-wide flex-wrap items-center justify-between gap-2 px-4 py-4 text-caption text-ink-subtle sm:px-6">
          <span>Notify</span>
          <span>Built for operations teams</span>
        </div>
      </footer>
    </div>
  );
}
