# Appfuxion Notify

Multi-tenant notification and campaign platform: companies send email, SMS and push
notifications to their customers at scale, and operations teams monitor every campaign from one
dashboard.

- **API** — NestJS (TypeScript), campaign service and delivery engine
- **Web** — React (TypeScript) operations dashboard
- **Shared** — the domain vocabulary both sides agree on (channels, statuses, transitions)
- **Design** — one token source that generates the Tailwind CSS v4 theme

## Requirements

- Node.js 24 or newer
- npm 11 or newer
- Docker (for the local stack — see `docker-compose.yml`)

## Layout

```
apps/api          NestJS API (ESM, Vitest)
apps/web          React + Vite dashboard (Vitest + Testing Library)
packages/shared   Domain types, enums and rules shared by both apps
design            tokens.json + the generator that produces tokens.css and theme.css
docs              PRD and the engineering playbook
```

## Getting started

```bash
npm install
npm run dev        # API on :3000, dashboard on :5173
```

The web app proxies `/health` and `/campaigns` to the API, so open <http://localhost:5173>.

## Scripts

| Command                                       | What it does                                          |
| --------------------------------------------- | ----------------------------------------------------- |
| `npm run dev`                                 | API and web dev servers together                      |
| `npm run dev:api`                             | API only, watch mode                                  |
| `npm run dev:web`                             | Web only                                              |
| `npm run build`                               | Build shared, then API, then web                      |
| `npm start --workspace @appfuxion/api`        | Run the built API                                     |
| `npm test`                                    | Design token tests + every workspace's tests          |
| `npm run test:e2e --workspace @appfuxion/api` | API end-to-end tests                                  |
| `npm run lint`                                | ESLint across the monorepo                            |
| `npm run format:check`                        | Prettier check                                        |
| `npm run typecheck`                           | TypeScript across every workspace                     |
| `npm run design:tokens`                       | Regenerate `design/tokens.css` and `design/theme.css` |

## Design tokens

`design/tokens.json` is the only place a colour, type size, radius, shadow or motion value is
written. `design/generate.mjs` generates two committed artifacts:

- `design/tokens.css` — runtime CSS custom properties, including the light and dark palettes
- `design/theme.css` — the Tailwind CSS v4 `@theme` blocks that expose semantic utilities
  (`bg-surface`, `text-ink-muted`, `rounded-md`, `shadow-raised`, `text-body`)

`npm test` fails when either file is stale, and a contrast test enforces WCAG 2.1 AA for every
declared foreground/background pair in both themes. See `design/README.md` for the palette,
type scale and the reasoning behind them.

## Environment

Copy `.env.example` to `.env` and adjust if needed. The API reads:

| Variable     | Default                 | Purpose                             |
| ------------ | ----------------------- | ----------------------------------- |
| `PORT`       | `3000`                  | API listen port                     |
| `WEB_ORIGIN` | `http://localhost:5173` | Allowed CORS origin for the web app |

The web dev server targets `http://localhost:3000`; set `API_URL` to point it elsewhere.

## Health

`GET /health` returns the service status and uptime. `GET /channels` returns the supported
delivery channels. Docker health checks and CI use the same endpoints.
