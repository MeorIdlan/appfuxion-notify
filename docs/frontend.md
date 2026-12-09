# Frontend

The operations dashboard is a React 19 + TypeScript app in `apps/web`, built on Vite and Tailwind
v4. It talks to the Campaign Service API on the same origin under `/api`; the design system lives in
`design/` and `design/README.md` is its contract.

## Routes

| Route              | Screen             | Reads                                                    |
| ------------------ | ------------------ | -------------------------------------------------------- |
| `/`                | Overview           | `GET /api/health`                                        |
| `/campaigns`       | Campaign list      | `GET /api/campaigns` (page, search, channel, status)     |
| `/campaigns/new`   | New campaign       | `POST /api/campaigns` (multipart)                        |
| `/campaigns/:id`   | Campaign detail    | `GET /api/campaigns/:id`, `POST …/retry-failures`        |
| anything else      | Not found          | —                                                        |

The shell (`src/App.tsx`) carries the navigation, the tenant field and the theme control; each
screen renders inside it through `<Routes>`. `main.tsx` composes the providers: React Query, the
tenant context, then the router.

## Data layer

React Query owns every server read and write. There is no hand-rolled fetch state anywhere, so
loading, error, retry and cache behaviour are the same everywhere.

| Query key                          | Screen        | Refresh                                            |
| ---------------------------------- | ------------- | -------------------------------------------------- |
| `['health']`                       | Overview      | every 30 s, manual refresh on demand                |
| `['campaigns', tenantId, params]`  | List          | every 5 s; tenant and every filter are part of key  |
| `['campaign', tenantId, id]`       | Detail        | every 5 s; invalidated after `retry-failures`       |

Rules that follow from that:

- **The tenant is part of every key.** Switching tenant can never show another tenant's cached
  page.
- **Filters are part of the key**, so a filter change is a new query rather than a patched one.
- **Writes invalidate what they changed.** `retry-failures` invalidates the detail query instead of
  guessing the new counters.
- **Defaults live in `lib/query.ts`**: one retry, five-second stale time, no refetch on window
  focus; mutations never retry.
- **The API base is `/api`** (`lib/api.ts`). `/campaigns` is a screen, `/api/campaigns` is a
  resource, and every request carries `x-tenant-id` from the one tenant field.

## The tenant seam

FR-8 scopes the API by `x-tenant-id`, never by body or query. `lib/tenant.tsx` holds that value in
one context, persisted in `localStorage`, surfaced once in the shell header. Screens read it and
show it; none of them owns it. A request made without a tenant is not sent at all — the query is
disabled and the screen asks for one.

## Components

- **`design/`** — the single source of design values. `tokens.json` generates `tokens.css` and
  `theme.css`; a test fails on a stale output or a contrast pair below AA.
- **`src/components/ui`** — shadcn registry primitives on Radix, restyled to the tokens: alert,
  badge, button, card, checkbox, dialog, dropdown-menu, input, label, pagination, progress, select,
  separator, skeleton, table, tabs, textarea, tooltip. No shadcn palette variable survives; a test
  enforces it.
- **Domain components** — `CampaignStatusPill` (status is a glyph and a word on a tone),
  `CsvField` (file select, parse progress, preview, rejections), `Charts` (throughput bars, status
  breakdown), `TenantField`, `Icon` (the one icon sprite).
- **`StateMessage`** — the one shape for "nothing to show": no rows, no match, no tenant, a failed
  request. Each screen supplies the words, the icon and the action.

## States

| Screen   | Loading                    | Empty                                | Error                                  |
| -------- | -------------------------- | ------------------------------------ | -------------------------------------- |
| Overview | "Checking the API health…" | —                                    | unreachable, with the reason and retry |
| List     | five skeleton rows         | "No campaigns yet" / "no match"      | state message with retry               |
| New      | parse progress with counts | rejected rows and blockers named     | API refusal kept beside the form       |
| Detail   | skeleton blocks            | "all succeeded" when no failures     | not found, or the failure with retry   |

States are never colour alone: each carries an icon and a sentence.

## Responsive

Mobile-first at 360 px, widened to 1280 px; the palette is checked in light, dark and the system
setting.

- The shell header wraps into three rows under `sm`: brand and theme, navigation, tenant field.
- Toolbars put search on its own full-width row and filters beside each other; controls keep a
  44 px target.
- Tables never squeeze: `Table` owns a horizontal scroller, so a wide campaign table scrolls inside
  its card while the page itself stays put.
- Cards stack to one column under `sm`, two under `lg`, four stat tiles under `lg`.

## Accessibility

- One icon set, painted in `currentColor`; decorative icons are `aria-hidden`.
- Focus is the global `:focus-visible` ring, never removed; reading order matches the DOM.
- Charts carry `role="img"` with a text summary, and the status breakdown repeats every count in a
  list.
- Documents the state in words: "Updated 5s ago", "3 deliveries requeued", "one sample so far".

## Known limits

- The campaign list is scoped to the header tenant, so its tenant column repeats that value; there
  is no cross-tenant view because the API has none.
- `GET /campaigns/:id` returns single metrics, not a time series, so the throughput chart plots the
  samples this screen observes and says so.
- Filters live in component state rather than the URL; a shared filter link is not supported yet.
