# Multi-Tenant Notification & Campaign Platform — PRD

Appfuxion take-home assessment v1, distilled into requirements. Track: **Full-stack** (Parts 0 + 1 + 3 + 4 + 5) plus **DevOps** (Part 6). Part 2 (mobile) is out of scope.

## Goal

A SaaS platform that lets companies (tenants) send large-scale notifications to their customers over **email**, **SMS**, and **push** (push is simulated). It must behave like the real systems banks, airlines and e-commerce use, under real constraints: unreliable, rate-limited providers; high throughput; strict multi-tenant isolation; and production-ready delivery.

## Tracks & parts in scope

| Part | Title | Deliverable |
|---|---|---|
| 0 | Engineering notes | `ENGINEERING_NOTES.md` (written last) |
| 1 | Frontend (React TS) | Operations dashboard |
| 3 | Backend (NestJS) | Campaign Service API + delivery engine |
| 4 | High throughput & scaling | 2M-recipient strategy + one implementation + benchmark |
| 5 | System design | Architecture diagram + Word doc |
| 6 | DevOps & delivery | Docker, docker-compose, CI pipeline |

## Functional requirements

### Part 1 — Operations Dashboard (React TypeScript)

- **FR-1 Create campaign** — form fields: `tenantId`, campaign name, channel (`EMAIL` / `SMS` / `PUSH`), message template, schedule time (now or scheduled), recipient CSV upload.
- **FR-2 CSV handling** — format `recipientId,email,phone`; validate on the client, preview the first rows, show upload progress, and surface errors with feedback.
- **FR-3 Campaign list** — table with Campaign ID, tenant, channel, total recipients, sent count, failed count, status (`SCHEDULED` / `RUNNING` / `COMPLETED` / `FAILED`), created time.
- **FR-4 List UX** — search & filtering, pagination, live updates (polling or websocket).
- **FR-5 Campaign detail** — delivery-rate graph, throughput (messages/minute), error breakdown, retry-queue size.
- **FR-6 Frontend standards** — proper state management (React Query / Redux / Zustand), component architecture, loading / error / empty states, responsive UI.

### Part 3 — Campaign Service API (NestJS)

- **FR-7 `POST /campaigns`** — accept CSV upload, store recipients, create the campaign record, enqueue async processing. Returns `202 Accepted`.
- **FR-8 `GET /campaigns`** — tenant-scoped, paginated, filterable list.
- **FR-9 `GET /campaigns/{id}`** — detail plus operational metrics.
- **FR-10 `POST /campaigns/{id}/retry-failures`** — re-enqueue failed deliveries.
- **FR-11 Simulated providers** — `POST /provider/email/send`, `/provider/sms/send`, `/provider/push/send`. Behaviour: latency 50–200 ms, failure rate 15–25%, rate limit 100 requests/min per channel. No external SMTP/SMS/push integration — log every notification output to the database.
- **FR-12 Status workflow** — `PENDING → PROCESSING → SENT / FAILED` (plus `SKIPPED`, `DELAYED`, `DISCARDED` from the rule engine).

### Part 3 — Required capabilities

- **FR-13 Async processing** — never send synchronously during the API request; worker pool / queue / batch processor.
- **FR-14 Retry strategy** — exponential backoff, a max retry limit, and the retry-failures endpoint.
- **FR-15 Idempotency (critical)** — guarantee no duplicate sends and safe reprocessing after crashes (idempotency keys, unique DB constraints, dedup store).
- **FR-16 Rate limiting** — strictly respect 100 requests/min per channel (token bucket).
- **FR-17 Streaming CSV** — process large CSVs row-by-row without loading the whole file into memory.
- **FR-18 Structured logging** — every log carries `tenantId`, `campaignId`, `notificationId`, `retryCount`, `status`, and a `correlationId` for distributed tracing.
- **FR-19 Data model** — `Tenant`, `Campaign`, `Recipient`, `NotificationJob`, `DeliveryAttempt`; every record tenant-scoped.
- **FR-20 Architecture** — DDD with clear bounded contexts (Campaign Management vs Notification Delivery), a rich domain model (Value Objects like `EmailAddress`, `TenantId`), EDA (async events like `CampaignCreated`, `NotificationSent`), and the transactional-outbox pattern.
- **FR-21 Concurrency** — efficient threads/non-blocking I/O; back-pressure for queue overflow.
- **FR-22 Resiliency** — circuit breakers to stop calling failing providers.
- **FR-23 Schema** — version-controlled migrations (Prisma/TypeORM migrations); strategic indexes on `tenant_id` and `status`.
- **FR-24 Tests** — unit tests for core logic (rate limiting, retries) and integration tests (DB/queue) — Testcontainers-equivalent.

### Part 3 — Business rules (Rule Engine)

| Rule | Level | Action | Reason |
|---|---|---|---|
| Global Suppression | Recipient | SKIP | Recipient unsubscribed |
| DND Window | Channel | DELAY | Outside social hours (10 pm–8 am) |
| Credit Check | Tenant | REJECT | Tenant over monthly billing limit |
| Deduplication | Campaign | DISCARD | Exact message sent in last 5 min |

- **FR-25 Global suppression** — check the Global Suppression List before enqueuing; an opted-out recipient is `SKIPPED`, not `FAILED`.
- **FR-26 Quiet hours** — for SMS and push, prevent sending 10 pm–8 am in the recipient's local timezone unless flagged `Transactional`.
- **FR-27 Data masking** — mask PII (full phone numbers, email bodies) in logs for GDPR/SOC2.
- **FR-28 Credit check** — enforce tenant campaign and message quotas against package limits (optional for junior; we do it).
- **FR-29 Deduplication** — block an exact message re-sent within 5 minutes.
- **FR-30 Rule engine** — implement the above rules through a simple rule engine, not scattered conditionals.

### Part 4 — High throughput & scaling

- **FR-31 2M-recipient scenario** — provide implementation + explanation of the scaling strategy for a campaign to 2 million recipients.
- **FR-32 Implement one** of: message queue (Kafka/RabbitMQ/BullMQ), batch workers, partitioned processing, or Redis coordination/locking.
- **FR-33 Must include** — back-pressure handling, bottleneck analysis, a rate-limiting strategy, and a benchmark / load-test script.

### Part 5 — System design

- **FR-34 Architecture diagram + written explanation** (Microsoft Word) covering:
  - Scaling — 10M notifications/day, many tenants sending simultaneously.
  - Reliability — provider down, retry storms, partial outages.
  - Data strategy — DB scaling, partitioning, retention.
  - Observability — throughput, failure rate, retry rate, queue backlog, processing latency.
  - Security — tenant isolation, API protection.

### Part 6 — DevOps & delivery

- **FR-35 Docker** — `Dockerfile`(s) and `docker-compose` to run the full system.
- **FR-36 CI pipeline** — build, test, lint, docker build, smoke test. Bonus: health checks, environment configs, multi-stage builds.
- **FR-37 Submission** — public source repo, `README.md` with run instructions, `ENGINEERING_NOTES.md`, system-design document.

## Non-functional requirements

- **NFR-1 High throughput** — 2M-recipient campaigns; designed for 10M notifications/day.
- **NFR-2 Multi-tenant isolation** — logical separation; no tenant can read or influence another's notifications.
- **NFR-3 Reliability** — no lost or duplicate deliveries; safe reprocessing after crashes.
- **NFR-4 Provider rate limiting** — 100 req/min/channel, enforced.
- **NFR-5 Observability** — structured logs (tenantId, campaignId, correlationId) + throughput/latency/failure metrics.
- **NFR-6 Production-ready delivery** — containerised, CI-gated, health-checked.

## Data model (minimum)

- **Tenant** — `id`, `name`, quota/credit fields.
- **Campaign** — `id`, `tenant_id`, `name`, `channel`, `template`, `schedule_time`, `status`, `total/sent/failed` counts, `created_at`.
- **Recipient** — `id`, `campaign_id`, `recipient_id`, `email`, `phone`.
- **NotificationJob** — `id`, `tenant_id`, `campaign_id`, `recipient_id`, `channel`, `status`, `retry_count`, `scheduled_at`, `idempotency_key`.
- **DeliveryAttempt** — `id`, `job_id`, `attempt`, `provider`, `status`, `response`, `at`.

All tables carry `tenant_id` and are indexed on `(tenant_id, status)`.

## Epics (backlog)

Built design-first: the system design (Part 5) runs right after the scaffold so the build follows the architecture, and the engineering notes (Part 0) are written last, after everything else.

1. **Foundation & CI** — monorepo scaffold (NestJS API + React web), migrations, local docker-compose, baseline CI.
2. **System Design** — Part 5: architecture diagram (OpenDesign) + Word doc. Runs early as the blueprint.
3. **Campaign Service API** — Part 3 APIs + data model + CSV streaming + tenant scoping.
4. **Notification Delivery Engine** — async queue, simulated providers, retry/backoff, idempotency, rate limiting, structured logging.
5. **Business Rules Engine** — suppression, quiet hours, masking, credit check, dedup (rule engine).
6. **Operations Dashboard** — Part 1 frontend (create campaign, list, detail, live updates).
7. **Scaling & Throughput** — Part 4 (2M recipients, queue/partitioning, back-pressure, benchmark).
8. **DevOps & Delivery** — Part 6 Docker/compose/CI + smoke test + submission polish.
9. **Engineering Notes (Part 0)** — `ENGINEERING_NOTES.md`, written last, reflects the whole build.
