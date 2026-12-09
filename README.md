# Appfuxion Notify

[![CI](https://github.com/MeorIdlan/appfuxion-notify/actions/workflows/ci.yml/badge.svg)](https://github.com/MeorIdlan/appfuxion-notify/actions/workflows/ci.yml)

Multi-tenant notification and campaign platform: companies send email, SMS and push
notifications to their customers at scale, and operations teams monitor every campaign from one
dashboard.

- **API** — NestJS (TypeScript), campaign service and delivery engine
- **Web** — React (TypeScript) operations dashboard
- **Shared** — the domain vocabulary both sides agree on (channels, statuses, transitions)
- **Design** — one token source that generates the Tailwind CSS v4 theme

## Scope

Parts 1, 3, 4, 5 and 6 of the assessment — the full-stack track. Part 2 (React Native) is not
attempted, and this is a repository rather than a hosted service: nothing is deployed to a server.
The engineering notes (Part 0) are `ENGINEERING_NOTES.md`, written last.

## Where the parts live

| Part                            | Where                                                                                                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0 — Engineering notes           | [`ENGINEERING_NOTES.md`](ENGINEERING_NOTES.md) the decisions, scaling, failures, limitations and production changes, written last                            |
| 1 — Frontend                    | `apps/web` the React + TypeScript dashboard; `design/` the tokens and the theme they generate; [`docs/frontend.md`](docs/frontend.md) its architecture       |
| 3 — Backend                     | `apps/api` the NestJS campaign service and delivery engine; [the API section](#api); [`docs/domain-model.md`](docs/domain-model.md) the domain               |
| 4 — High throughput and scaling | [`docs/scaling.md`](docs/scaling.md) the strategy; [`docs/scaling-benchmark.md`](docs/scaling-benchmark.md) the measurements; `tools/benchmark/` the harness |
| 5 — System design               | [`docs/system-design.md`](docs/system-design.md) and its Word copy `docs/system-design.docx`; [`docs/diagrams/`](docs/diagrams/README.md) the figure         |
| 6 — DevOps and delivery         | [`docker-compose.yml`](docker-compose.yml), both `Dockerfile`s, [`ci.yml`](.github/workflows/ci.yml); the run and CI sections below                          |

## System design

![Architecture: clients, edge and API, data and queue, delivery, observability and cross-cutting concerns](docs/diagrams/system-architecture.png)

How the platform is meant to hold at ten million notifications a day: provider-bound scaling, retries
that survive a provider outage, a queue fed in waves, partitioned retention, the five signals that get
alerted on, and tenant isolation in three layers.

- [System design](docs/system-design.md) — the written explanation (Part 5). Word version:
  `docs/system-design.docx`, generated from the Markdown by `docs/tools/build-docx.py`.
- [Diagram](docs/diagrams/system-architecture.svg) — full size, with
  [its legend](docs/diagrams/README.md).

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
docs              PRD, system design, scaling plan and domain model
```

### Bounded contexts

The API is a modular monolith with two bounded contexts and a shared kernel:

```
apps/api/src/shared      TenantId, EmailAddress, PhoneNumber, CorrelationId, the event envelope
apps/api/src/campaigns   Campaign Management: the Campaign aggregate, ingest, list, detail, retries
apps/api/src/delivery    Notification Delivery: the Notification aggregate, transitions, retry policy
```

Contexts never import each other; they communicate through domain events written to
`outbox_events` in the same transaction as the state change. [`docs/domain-model.md`](docs/domain-model.md)
has the aggregates, value objects, event catalogue and the outbox mechanics.

## Documentation

| Document                                                 | What it holds                                                                                                 |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| [`ENGINEERING_NOTES.md`](ENGINEERING_NOTES.md)           | Part 0: architecture decisions, scaling, failure scenarios, limitations, production changes and AI assistance |
| [`docs/system-design.md`](docs/system-design.md)         | Part 5: scaling, reliability, data, observability and security                                                |
| [`docs/scaling.md`](docs/scaling.md)                     | Part 4: the 2M-recipient strategy, the back-pressure valves, partitioning and retention                       |
| [`docs/scaling-benchmark.md`](docs/scaling-benchmark.md) | Part 4: measured ingest and delivery capacity on this host, and how it was measured                           |
| [`docs/domain-model.md`](docs/domain-model.md)           | The aggregates, value objects, event catalogue and the outbox                                                 |
| [`docs/frontend.md`](docs/frontend.md)                   | The dashboard's architecture: state, routing, the API seam and the design system                              |
| [`docs/prd.md`](docs/prd.md)                             | The requirements this repository answers, distilled from the assessment                                       |

## Getting started

```bash
npm install
npm run dev        # API on :3000, dashboard on :5173
```

The web app proxies `/health` and `/campaigns` to the API, so open <http://localhost:5173>.

## Run the whole system (Docker)

```bash
cp .env.example .env      # optional: override ports and credentials
docker compose up --build
```

| Service  | URL                      | Notes                                                                                     |
| -------- | ------------------------ | ----------------------------------------------------------------------------------------- |
| web      | <http://localhost:8080>  | nginx serves the built dashboard and proxies the API                                      |
| api      | <http://localhost:3000>  | applies migrations, then serves; runs the delivery worker; `/health/ready` gates the web  |
| postgres | `localhost:5432`         | `notify/notify`, data in the `postgres-data` volume                                       |
| rabbitmq | <http://localhost:15672> | delivery queue, `notify/notify`; management UI on 15672, AMQP on 5672, data in its volume |
| redis    | internal only            | the shared provider token buckets and the dedup keys; no host port                        |

Every service declares a healthcheck, and `depends_on` gates each start on the one it needs:
`api` waits for postgres, redis and rabbitmq to report healthy, and `web` waits for `api`. Both
images are multi-stage and run as non-root: `node` for the API and uid 101 for the unprivileged
nginx image. The API container runs `prisma migrate deploy` before starting, retrying while Postgres
comes up; set `RUN_MIGRATIONS=false` to skip that. The API container is also a delivery node
(`DELIVERY_WORKER_ENABLED=true`), so a single `compose up` sends as well as serves.

Override host ports with `WEB_PORT`, `API_PORT`, `POSTGRES_PORT`, `RABBITMQ_PORT` and
`RABBITMQ_MANAGEMENT_PORT`, the database credentials with `POSTGRES_USER`, `POSTGRES_PASSWORD` and
`POSTGRES_DB`, and the broker credentials with `RABBITMQ_USER` and `RABBITMQ_PASSWORD`. On a Podman
machine, `podman compose` replaces `docker compose`.

A rootless Podman machine seeds the RabbitMQ volume with a `.erlang.cookie` that the broker's own
user cannot read, so the first `compose up` stops with `Error when reading
/var/lib/rabbitmq/.erlang.cookie: eacces`. Give the volume to the image's `rabbitmq` user (uid 100)
and start again; Docker does not need this step:

```bash
podman run --rm -v appfuxion-notify_rabbitmq-data:/x alpine chown -R 100:100 /x
podman compose up -d --wait
```

Seed the compose database from the host once it is healthy:

```bash
DATABASE_URL=postgresql://notify:notify@localhost:5432/notify npm run db:seed
```

## Scripts

| Command                                       | What it does                                                   |
| --------------------------------------------- | -------------------------------------------------------------- |
| `npm run dev`                                 | API and web dev servers together                               |
| `npm run dev:api`                             | API only, watch mode                                           |
| `npm run dev:web`                             | Web only                                                       |
| `npm run build`                               | Build shared, then API, then web                               |
| `npm start --workspace @appfuxion/api`        | Run the built API                                              |
| `npm test`                                    | Design token tests + every workspace's tests                   |
| `npm run test:e2e --workspace @appfuxion/api` | API end-to-end tests                                           |
| `npm run lint`                                | ESLint across the monorepo                                     |
| `npm run format:check`                        | Prettier check                                                 |
| `npm run typecheck`                           | TypeScript across every workspace                              |
| `npm run design:tokens`                       | Regenerate `design/tokens.css` and `design/theme.css`          |
| `npm run db:migrate`                          | Create and apply a migration (development)                     |
| `npm run db:deploy`                           | Apply committed migrations (CI and environments)               |
| `npm run db:seed`                             | Seed two development tenants                                   |
| `npm run db:test`                             | Database integration suite against a real Postgres             |
| `npm run benchmark -- ingest --rows 200000`   | Ingest capacity on this host (`docs/scaling-benchmark.md`)     |
| `npm run benchmark -- delivery --rows 12000`  | Delivery capacity: real worker, broker, limiter, stub provider |

## Design tokens

`design/tokens.json` is the only place a colour, type size, radius, shadow or motion value is
written. `design/generate.mjs` generates two committed artifacts:

- `design/tokens.css` — runtime CSS custom properties, including the light and dark palettes
- `design/theme.css` — the Tailwind CSS v4 `@theme` blocks that expose semantic utilities
  (`bg-surface`, `text-ink-muted`, `rounded-md`, `shadow-raised`, `text-body`)

`npm test` fails when either file is stale, and a contrast test enforces WCAG 2.1 AA for every
declared foreground/background pair in both themes. See `design/README.md` for the palette,
type scale and the reasoning behind them.

## Data model

Prisma 7 with the node-postgres driver adapter. The schema lives at
`apps/api/prisma/schema.prisma`; migrations are committed SQL under
`apps/api/prisma/migrations/`.

| Table               | Holds                                                                                 |
| ------------------- | ------------------------------------------------------------------------------------- |
| `tenants`           | A company: slug, name, timezone, monthly message limit, remaining credits             |
| `campaigns`         | One send request: channel, template, schedule, status, recipient/sent/failed counters |
| `recipients`        | An uploaded row: the tenant's own recipient ID, email, phone, timezone                |
| `notification_jobs` | The delivery unit: channel, status, retry count, schedule, unique idempotency key     |
| `delivery_attempts` | Every provider call: attempt number, provider, outcome, response                      |

Every table carries `tenant_id`. Campaigns and jobs are indexed on `(tenant_id, status)`; jobs have a
unique `idempotency_key` and a `(status, scheduled_at)` index for claiming due work. Deleting a
tenant or campaign cascades through everything it owns. The aggregates and events behind the tables
are in [`docs/domain-model.md`](docs/domain-model.md); the storage strategy is in
[`docs/system-design.md`](docs/system-design.md).

## API

Every `/campaigns` call acts for one tenant. Until authentication lands, that tenant is the
`x-tenant-id` header (a tenant id or slug); the OIDC tenant claim replaces it, and no route accepts a
tenant from the body or the query.

### Create a campaign

`POST /campaigns` takes `multipart/form-data` and answers `202 Accepted` once every row is stored
and a `PENDING` job exists for each recipient. It never waits for delivery.

| Part           | Required | Notes                                                         |
| -------------- | -------- | ------------------------------------------------------------- |
| `name`         | yes      | 1–120 characters                                              |
| `channel`      | yes      | `EMAIL`, `SMS` or `PUSH`                                      |
| `template`     | yes      | Up to 2000 characters                                         |
| `scheduleTime` | no       | ISO-8601; absent or in the past means "as soon as due"        |
| `file`         | yes      | CSV `recipientId,email,phone`; email for EMAIL, phone for SMS |

```bash
curl -i -X POST http://localhost:3000/campaigns \
  -H 'x-tenant-id: acme-airlines' \
  -F 'name=Winter sale' \
  -F 'channel=EMAIL' \
  -F 'template=Hello {{name}}' \
  -F 'file=@recipients.csv'
```

Send the metadata fields **before** the file part: the CSV is parsed as it arrives, so the API
refuses a file-first body with a message saying so rather than holding the upload.

The CSV is read row by row (`csv-parse` over the request stream): nothing is buffered in memory or
written to disk, and rows are written in batches of 500 in a transaction that also inserts their
jobs. One bad row fails the whole upload with `400` naming the line, and the campaign is deleted, so
there is never a half-imported campaign. Duplicate `recipientId`s keep the first row. The upload is
capped by `CAMPAIGN_CSV_MAX_BYTES` (default 256 MiB), which the tenant limit will tighten.

```json
{
  "id": "5d0e…",
  "tenantId": "…",
  "name": "Winter sale",
  "channel": "EMAIL",
  "template": "Hello {{name}}",
  "scheduleTime": null,
  "status": "SCHEDULED",
  "totalRecipients": 2,
  "sentCount": 0,
  "failedCount": 0,
  "createdAt": "2026-12-08T15:00:00.000Z"
}
```

Errors share one shape; a CSV problem carries the line and field:

```json
{
  "statusCode": 400,
  "error": "Bad Request",
  "message": "line 3: email must be a valid email address",
  "details": { "row": 3, "field": "email", "reason": "must be a valid email address" }
}
```

`400` malformed metadata, header or row · `404` unknown tenant · `413` file above the cap.

### List campaigns

`GET /campaigns` returns one page of the calling tenant's campaigns, newest first, with a page
envelope. The rows and the total come from one database snapshot, so the footer never disagrees with
the table.

| Query      | Default | Notes                                                            |
| ---------- | ------- | ---------------------------------------------------------------- |
| `page`     | `1`     | 1-based; past the end returns an empty `data` and the real total |
| `pageSize` | `20`    | Clamped to 100                                                   |
| `status`   | —       | `SCHEDULED`, `RUNNING`, `COMPLETED`, `FAILED`                    |
| `channel`  | —       | `EMAIL`, `SMS`, `PUSH`                                           |
| `search`   | —       | Case-insensitive substring of the campaign name                  |
| `order`    | `desc`  | `asc` or `desc` by creation time                                 |

```bash
curl -s 'http://localhost:3000/campaigns?status=RUNNING&page=2&pageSize=25' \
  -H 'x-tenant-id: acme-airlines'
```

```json
{
  "data": [
    {
      "id": "5d0e…",
      "name": "Winter sale",
      "channel": "EMAIL",
      "status": "RUNNING",
      "totalRecipients": 1840,
      "sentCount": 1200,
      "failedCount": 14,
      "createdAt": "2026-12-08T15:00:00.000Z"
    }
  ],
  "page": 2,
  "pageSize": 25,
  "total": 61,
  "totalPages": 3
}
```

An unknown `status`/`channel`, a page below 1 or a malformed `order` is a `400`; an unknown tenant is
a `404`.

### Campaign detail and metrics

`GET /campaigns/{id}` returns the campaign and the metrics the detail screen draws (FR-9, FR-5). The
whole measurement is one database snapshot, and a campaign that does not exist and one that belongs to
another tenant are the same `404`, so the endpoint cannot confirm an id it should not.

```json
{
  "campaign": {
    "id": "5d0e…",
    "name": "Winter sale",
    "status": "RUNNING",
    "totalRecipients": 1840
  },
  "metrics": {
    "deliveryRate": 0.6522,
    "throughputPerMinute": 96,
    "retryQueueSize": 14,
    "statusCounts": {
      "PENDING": 612,
      "PROCESSING": 8,
      "SENT": 1200,
      "FAILED": 14,
      "SKIPPED": 6,
      "DELAYED": 0,
      "DISCARDED": 0
    },
    "errorBreakdown": [
      { "reason": "provider_timeout", "count": 9 },
      { "reason": "invalid_number", "count": 5 }
    ]
  }
}
```

| Field                 | Meaning                                                                   |
| --------------------- | ------------------------------------------------------------------------- |
| `deliveryRate`        | `SENT / totalRecipients`, 0 when the campaign has no recipients           |
| `throughputPerMinute` | Successful delivery attempts in the last 60 seconds                       |
| `retryQueueSize`      | `FAILED` jobs — what `retry-failures` will re-enqueue                     |
| `statusCounts`        | Every notification status, zero-filled, so a chart never has holes        |
| `errorBreakdown`      | Provider failure reasons from the attempt record, largest first, top five |

A malformed id is a `400`; a well-formed id that is not this tenant's campaign is a `404`.

### Retry failed deliveries

`POST /campaigns/{id}/retry-failures` re-enqueues every `FAILED` job of one campaign and answers
`202`. The jobs keep their idempotency keys — a retry is the same message, so it cannot be sent twice
— and get a fresh retry budget (`retryCount` 0) and a `scheduled_at` of now. `SENT`, `SKIPPED` and
`DISCARDED` jobs are untouched. A `FAILED` campaign moves back to `RUNNING` when at least one job was
requeued, and keeps its status when there was nothing to retry.

```bash
curl -i -X POST http://localhost:3000/campaigns/5d0e…/retry-failures -H 'x-tenant-id: acme-airlines'
```

```json
{ "campaignId": "5d0e…", "requeued": 14, "status": "RUNNING" }
```

Calling it twice is safe: the second call reports `requeued: 0`. A malformed id is a `400`; an id that
is not this tenant's campaign is a `404`.

## Environment

Copy `.env.example` to `.env` and adjust if needed. It is the complete list: every variable the API
reads by name and every variable `docker-compose.yml` interpolates is documented there, and
`npm test` (`tools/config.test.mjs`) fails when a setting is added to one and not to the other.

The API reads:

| Variable       | Default                                             | Purpose                             |
| -------------- | --------------------------------------------------- | ----------------------------------- |
| `DATABASE_URL` | `postgresql://notify:notify@localhost:55432/notify` | Postgres connection string          |
| `PORT`         | `3000`                                              | API listen port                     |
| `WEB_ORIGIN`   | `http://localhost:5173`                             | Allowed CORS origin for the web app |

The web dev server targets `http://localhost:3000`; set `API_URL` to point it elsewhere.

## Health

`GET /health` is a liveness probe and never touches the database. `GET /health/ready` pings Postgres
and returns `200 { status: "ready", database: "up" }` or `503 { status: "unavailable", database:
"down" }`. `GET /channels` returns the supported delivery channels. Docker health checks and CI use
these endpoints.

Readiness covers the database only, on purpose: the API serves without a broker and the delivery
worker is opt-in, so a RabbitMQ outage must not take the dashboard down with it. The smoke test
checks the other half separately - that the worker in the API container is actually attached to the
broker (see [Continuous integration](#continuous-integration)).

## Continuous integration

`.github/workflows/ci.yml` runs on every push and pull request to `main`, with read-only
permissions and concurrency cancellation:

1. **Lint, typecheck, build and test** — `npm ci`, lint, `format:check`, typecheck, build, the design,
   shared, API and web suites, the database suite against a Postgres 17 service, then the seed.
2. **Build images and smoke-test the stack** - builds both images, starts compose, waits for
   `/health/ready` through the web proxy, asserts the channels endpoint and the app shell, then
   asserts that every `delivery.<channel>.v2` queue in RabbitMQ has a consumer attached: the API
   container is also the delivery node, so a stack whose worker never reached the broker fails the
   run instead of hiding behind a healthy HTTP probe. The stack is torn down even when a step fails.
