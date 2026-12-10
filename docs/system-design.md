# System design

**Appfuxion take-home · Part 5 (FR-34)**

How Appfuxion Notify delivers email, SMS and push notifications at ten million a day, what it does
when a provider fails, how it stores and ages out the data, what it measures, and how one tenant is
kept away from another.

| | |
| --- | --- |
| Requirement | FR-34 — architecture diagram plus a written explanation covering scaling, reliability, data strategy, observability and security |
| Diagram | [`diagrams/system-architecture.svg`](diagrams/system-architecture.svg) (PNG beside it), legend in [`diagrams/README.md`](diagrams/README.md) |
| Status in this repo | Built: the monorepo, the schema, the campaign API, the delivery engine, the rule engine, the dashboard, the compose stack and CI. This document describes the target production design. Parts of it, including the API gateway, OIDC, row-level security and request limits, are not built; see `ENGINEERING_NOTES.md` §4 and §5. |

---

## 1. What the system does

A tenant uploads a CSV of recipients, writes a message, chooses a channel and a send time, and the
platform delivers it through a provider. The interesting part is not the happy path — it is the three
things that make a notification system hard:

1. **Do not lose a message.** A crash, a restart or a redeploy must not drop a send.
2. **Do not send it twice.** A retry must not become a second SMS.
3. **Do not let one tenant hurt another.** A two-million-recipient blast may not delay a different
   tenant's password reset.

Everything below follows from those three, plus one uncomfortable fact about the providers.

### 1.1 The constraint that shapes the design

| Constraint | Value | Why it matters |
| --- | --- | --- |
| Provider rate limit | 100 requests/min per channel, per account | The provider is the ceiling, not the API. Ten million a day is a quota problem before it is a compute problem. |
| Provider failure rate | 15–25% per attempt | Retries are ordinary traffic, not an exception — about 1.25 attempts per message at 20%. |
| Provider latency | 50–200 ms | Workers are I/O bound; concurrency matters far more than CPU. |
| Target throughput | 10M notifications/day | 116 a second on average, roughly 1,200 a second at a ten-times burst. |
| Largest campaign | 2M recipients | Ingest must stream; nothing may hold two million rows in a request. |
| Isolation | Strict, per tenant | Tenant is a column on every row — not just an auth claim. The delivery bucket and queue are keyed per channel. |

One provider account at 100 a minute delivers **144,000 a day per channel**. Ten million a day needs
roughly **70 accounts' worth of quota per channel**, or commercial quotas that size. That number is the
design's centre of gravity: it is why the architecture scales *provider accounts and workers* rather
than API pods, and why the demo — one simulated provider per channel — is honest about running at the
provider's pace rather than the platform's.

### 1.2 The stack, and where it departs from a preference

The assessment says it *prefers* Java Spring Boot; this repository is NestJS. That is a deliberate
choice, not an oversight: one language across API, dashboard and the shared domain package, in a repo
that already ran with TypeScript. Every pattern the assessment evaluates is implemented rather than
imported — the library names in the brief are examples, not requirements:

| The assessment prefers | This repo uses | The equivalent guarantee |
| --- | --- | --- |
| Spring Boot (Part 3) | NestJS | DDD boundaries, value objects (`TenantId`, `EmailAddress`), EDA, outbox, circuit breaker, token bucket — all in the shared domain package and the API modules |
| Bucket4j / Resilience4j | Redis Lua token bucket, in-process circuit breaker | The bucket is shared across every API and worker replica, which the in-process library cannot do; the breaker is per provider and channel |
| Flyway / Liquibase | Prisma migrations | Version-controlled SQL, applied by `migrate deploy`, reviewed like code; no manual SQL against a shared database |
| Kafka / RabbitMQ (Part 4) | **RabbitMQ**, with Redis for coordination | Per-message ack, requeue, delayed retry and dead-letter are native; see §3.3 |

The provider itself is the fourth departure: `POST /provider/{email,sms,push}/send` ships with the
API, but the worker calls it **over HTTP** like a real vendor. The adapter, timeout, breaker and rate
limiter are therefore exercised for real — an in-process "provider" would make the demo pass while
skipping exactly the failure handling the assessment is testing.

---

## 2. The architecture in one picture

![System architecture: clients, edge and API, data and queue, delivery, observability and cross-cutting concerns](diagrams/system-architecture.png)

*Full-size figure: [`diagrams/system-architecture.svg`](diagrams/system-architecture.svg). How to
read the bands and arrows: [`diagrams/README.md`](diagrams/README.md).*

Read it left to right. Each band is a trust and scaling boundary, not just a grouping.

**1 · Clients.** The operations dashboard creates campaigns, lists them and reads delivery detail. It
validates the CSV in the browser and holds no delivery state; a closed browser does not stop a
campaign.

**2 · Edge and API.** The API gateway terminates TLS, applies the WAF, authenticates the JWT and
applies a per-tenant request limit. The campaign service is a stateless NestJS process; N replicas sit
behind the gateway and any of them can serve any request. Inside it are four responsibilities: ingest
(`POST /campaigns` plus the CSV stream), the rule engine, the query API, and the outbox relay with the
job feeder. The API **never calls a provider** — that seam is what makes delivery a separate scaling
problem.

**3 · Data and queue.** PostgreSQL is the system of record and RabbitMQ is the work queue. A job is a
row; the queue carries only job ids. The outbox table is written in the same transaction as the state
change, and the relay publishes it with publisher confirms. That ordering is what makes "commit but
crash before publish" a non-event. Redis sits beside the broker for the two things that must be
shared and cheap: the token buckets and the dedup keys.

**4 · Delivery.** Workers claim jobs, call the provider through an adapter, and write the result back
to the row. A claim is conditional (`UPDATE … WHERE status = 'PENDING' RETURNING`), every attempt is
recorded under a unique `(job_id, attempt)`, and each channel has its own adapter, connection pool and
circuit breaker.

**Right column — observability and control.** One trace per notification, the five metrics the
requirement names, structured logs with PII masked, alerts at the thresholds in §6, and a dead-letter
queue that keeps what failed with enough context to replay it.

**Bottom strip — cross-cutting.** Isolation, idempotency, back-pressure, retention and supply chain
apply to every component, which is why they are not drawn inside any one of them.

---

## 3. Scaling to ten million a day

### 3.1 The arithmetic first

| Quantity | Calculation | Result |
| --- | --- | --- |
| Average rate | 10,000,000 ÷ 86,400 | **116/s** |
| Burst rate (10× campaign arrivals) | 116 × 10 | **~1,200/s** |
| Attempts per message at 20% failure | 1 ÷ (1 − 0.20) | **1.25** |
| Attempt rows per day | 10M × 1.25 | **12.5M** |
| Rows written per day (jobs + attempts) | 10M + 12.5M | **22.5M ≈ 6 GB before indexes** |
| Provider quota, one account, one channel | 100 × 1,440 | **144,000/day** |
| Provider accounts to reach 10M/day per channel | 10,000,000 ÷ 144,000 | **~70** |
| 2M campaign delivered in 30 minutes | 2,000,000 ÷ 30 | **66,667/min ≈ 667 account-equivalents on one channel** |

Two conclusions come out of that table, and they drive everything else:

- **The system is provider-bound, not CPU-bound.** At steady state two or three delivery workers
  saturate the quota; adding application replicas adds idle capacity and nothing else.
- **A single campaign cannot beat the quota either.** A 2M send is therefore *scheduled across
  channels and time* (and across accounts where the tenant has them), not forced through at full
  speed. The platform states the finish time rather than accepting a campaign it cannot deliver.

### 3.2 Walk-through: a two-million-recipient campaign

The requirement's largest case, stage by stage, with the numbers each stage actually sees.

1. **Upload.** `POST /campaigns` receives a streamed multipart CSV. A parser reads it row by row; the
   request never buffers the file. The write path runs at **2.2–2.4 k rows/s** on a containerised
   development host, so two million rows take **about 15 minutes** (`docs/scaling-benchmark.md`),
   with flat memory.
2. **Persist.** Rows are written in batches of 500 inside transactions that also append an outbox
   row: about **8,000 statements for 4M rows** (2M recipients + 2M jobs). That is a few minutes on a
   modest box and around a minute on a tuned primary. Campaign counters live on the campaign row, so
   nothing has to aggregate jobs later.
3. **Feed the queue in waves.** The feeder reads due jobs from `notification_jobs` on the
   `(shard, status, scheduled_at)` index in batches of `DELIVERY_FEED_BATCH` (200) and publishes them
   with publisher confirms, at the rate the quota allows. A campaign's jobs all share one shard (a
   hash of the campaign id), so several feeder processes take disjoint shards instead of contending
   over one global order, and a 2M campaign cannot push every other tenant's work behind it
   (`docs/scaling.md` §3). Two million messages are never in the broker at once: the queue holds
   minutes of work, so a broker restart is cheap and memory is bounded by design rather than by luck.
4. **Deliver.** Workers claim by channel and call the provider inside its bucket. At 100/min per
   account one account finishes 2M in about **14 days**, so the plan is a schedule the customer can
   see — spread across channels, accounts and the agreed send window.
5. **Report.** Statuses and counters are written back as each outcome commits; the dashboard polls,
   so a row update never triggers a per-user websocket storm. `GET /campaigns/:id` states the
   **estimated finish time** from the work still queued and the capacity the platform may spend,
   rather than from the campaign's observed rate (`docs/scaling.md` §1, §6).

### 3.3 Queues, workers and back-pressure

- **Broker: RabbitMQ.** Quorum queues per channel (`delivery.email`, `delivery.sms`,
  `delivery.push`), a retry lane, a dead-letter queue, and publisher confirms so the feeder knows a
  message is durable before it moves on. Chosen over Kafka because this workload is per-message work
  distribution: ack, nack, requeue and per-queue TTL are native, and a delayed retry is a TTL queue
  with a dead-letter exchange instead of a scheduler we would have to build and operate. Kafka would
  fit a multi-consumer event log better; when analytics needs one, the events are mirrored there.
- **Worker concurrency:** I/O bound — 20 in-flight calls per worker at 50–200 ms gives roughly
  100 messages/s per worker in practice. Scale the pool on **queue age**, not CPU.
- **Back-pressure** is applied at three places, because a queue is a buffer and buffers hide trouble:
  the CSV stream pauses when the write backlog grows; the feeder only publishes what the quota and the
  queue bound allow; and a campaign that would push past the bound is rejected at the door with `429`
  and `Retry-After` rather than accepted and left to time out.
- **Queue memory** stays small by construction — wave feeding means a one-million-message backlog
  never exists to be measured, and `x-max-length` with an overflow dead-letter is the backstop if
  something unexpected stops the workers.
- **The cache is not the queue.** Redis holds the token buckets (atomic Lua check-and-decrement) and
  the dedup keys with their TTL. Both must be shared across replicas, which is exactly what Redis is
  good at; neither is a place where a message may live.

### 3.4 Many tenants at once

Fairness in this build is **campaign-level**, and the boundary of that is stated rather than implied:

- The job table is partitioned by a **campaign-affine shard** (`md5(campaignId)` over 16 fixed
  shards). When the feed runs as several processes, each takes a disjoint set of shards, so one large
  campaign occupies a fraction of the feed and cannot own every process's head-of-queue.
- The token bucket is **per channel** (`notify:rate:<channel>`), which is exactly the provider's
  contract (FR-16). There is no per-tenant bucket in this build.
- With the **default single feeder** there is no cross-tenant fairness: a two-million-recipient
  campaign sits at the head of the feed and the channel quota ahead of a small tenant's transactional
  message. Per-tenant weighted fair queuing — a scheduler plus a share policy — is deliberately out of
  scope (`docs/scaling.md` §7); the platform bounds the damage with the backlog door (`429`) rather
  than claiming a fairness it does not implement.

### 3.5 Bottleneck analysis

The honest ordering of what breaks first, and what to do about each.

| Rank | Bottleneck | First shows up as | Mitigation |
| --- | --- | --- | --- |
| 1 | **Provider quota** (100/min/account) | Queue age grows while workers idle | More provider accounts, sharded buckets per account, channels in parallel; schedule the campaign honestly |
| 2 | **CSV ingest write path** (4M rows for a 2M send) | Ingest busy, API p95 climbing | Batched `COPY`/multi-row inserts, chunked parallel writers, larger batches |
| 3 | **Postgres write IOPS and index maintenance** | Commit latency, autovacuum lag | Time partitions, fewer indexes per partition, batch commits, replica for reads |
| 4 | **Broker confirms** | Feeder throughput, publish latency | Publisher-confirm batching, more feeder lanes, larger prefetch on consumers |
| 5 | **Worker count vs quota** | Worker saturation with the quota unused | Scale workers on queue age; cap at quota ÷ per-worker throughput |
| 6 | **Dashboard read load** | Slow list/detail during a big send | Read replica, denormalised counters, pagination, polling with an ETag |
| 7 | **Single primary failover** | Everything, briefly | Documented 503 + `Retry-After`; promote replica; outbox holds events |

Nothing on that list is solved by adding API replicas, which is exactly why the API is kept thin.

### 3.6 What was rejected, and what would change the decision

- **Kafka as the job queue.** Attractive at this volume, but it turns per-message work distribution
  into offset management, and a delayed retry becomes a scheduler or a set of retry topics. The trigger
  to revisit: several independent consumers (analytics, billing, webhooks) where the log itself is the
  product.
- **Filling the queue with a whole campaign.** Simple to write, and it makes broker memory a function
  of campaign size; wave feeding is the correction.
- **Sharding Postgres by tenant.** Real at the next order of magnitude. At 10M/day one partitioned
  primary with replicas is sufficient, and a shard key adds joins, migrations and failure modes that
  buy nothing yet. The trigger: a single primary's write IOPS, or a store larger than its maintenance
  windows allow.
- **Per-tenant databases.** Strong isolation, poor density, painful operations at the low end.
  Isolation is enforced in three layers instead (§7).
- **A microservice per bounded context.** The seam (API writes rows, workers call providers) already
  gives independent scaling; separate deployments would add network hops without adding capacity.

---

## 4. Reliability

### 4.1 What "delivered" means

The platform is **at-least-once, made effectively once**:

- The idempotency key is `hash(tenant, campaign, recipient, channel, template version)` and is unique
  in the database, so a replayed campaign upload cannot create a second job for the same message.
- A worker claims with `UPDATE … WHERE status = 'PENDING' RETURNING`; a second worker that races gets
  no row and does nothing.
- Each attempt is a row under a unique `(job_id, attempt)`, so a retry that runs twice is rejected by
  the database rather than delivered twice.
- RabbitMQ delivers at least once: an unacked message returns to the queue when its consumer dies.
  Correctness does not depend on the broker being exactly-once, which is the point of the row being
  the truth.
- The same key travels to the provider as its `Idempotency-Key`. The simulated provider keeps a
  partial unique index on `(tenant, key)` where the message was accepted, so a redelivery returns the
  original receipt instead of sending again. That closes the window described below for this build.

**The residual risk, stated plainly:** the worker cannot close that window by itself — if the process
dies after the provider accepted the call and before the attempt row commits, the job is retried. The
provider-side key is what makes it harmless here; with a real provider that has no idempotency support
(plain SMTP, most SMS aggregators) the recipient could receive the message twice. The window is a
single commit, and it is documented rather than hidden behind the phrase "exactly once".

### 4.2 A provider is down

Providers fail 15–25% of the time by design, so "down" is the same machinery at a higher rate.

1. **Providers fail 15–25% of the time by design**, so "down" is the same machinery at a higher rate.
2. Failures are counted per provider and channel as **consecutive retryable failures** (a success
   resets the count), **in each worker process** (the way Resilience4j works). With N replicas the
   provider sees at most N × threshold attempts before
   every breaker is open; a shared breaker would need Redis and buys little, because a process that has
   stopped calling is already doing its part.
3. Past the threshold the **circuit opens** for 30 seconds: no calls leave, which stops us hammering a
   provider that is already failing. Only retryable outcomes (5xx, timeouts, 429) count — a 422 means
   the provider is healthy and the message is not.
4. Jobs caught by an open circuit are **deferred as `DELAYED`**, not failed. A campaign's `FAILED`
   count covers messages that exhausted their retries, not messages waiting behind an outage.
5. After 30 seconds the circuit half-opens: one call probes the provider. Success closes it; failure
   reopens it for another interval.
6. Each channel has its own adapter, bucket and breaker (**bulkhead**), so an email outage does not
   stop SMS or push.
7. If the outage outlasts the retry budget, the job lands in the **dead-letter queue** with its
   attempts and the provider's response, ready to replay.

### 4.3 Retry storms

With a 20% failure rate every message costs 1.25 attempts; that multiplication is normal. What makes a
storm is *correlated* retries — every failed job retrying after exactly the same delay, at the same
boundary, forever.

- **Exponential backoff:** 30 seconds base, doubling per attempt (30 s, 1 min, 2 min, 4 min, 8 min),
  capped at 30 minutes, five attempts in total. The schedule is persisted on the job
  (`scheduled_at`), so a restart resumes it instead of restarting it.
- **A separate retry lane:** `delivery.<channel>.retry.<step>` is one delay queue per backoff step,
  a classic queue with a per-queue TTL that dead-letters back to the channel queue when it expires.
  One queue per step matters: a shared queue with mixed TTLs lets a five-minute retry block the
  thirty-second ones behind it. Healthy fresh traffic stays ahead of the retry backlog, so a bad
  provider degrades one lane rather than the platform. Priority queues are deliberately not used:
  quorum queues ignore message priority, and one lane per class is easier to alert on.
- **The database is the fallback.** The retry is also a `PENDING` row with its `scheduled_at`, so if
  the delay message is lost (broker restart, publish failure) the feeder publishes it when it is due.
  A duplicate from both paths is harmless: the claim is conditional.
- **A retry only happens for retryable outcomes.** A 4xx that means "this recipient is invalid" is a
  `FAILED`, not a retry; only 5xx, timeouts and 429 are retried.
- **Jitter is a queue setting, not a schedule change.** The delay queues carry uniform TTLs so the
  persisted schedule stays exact and testable; retries spread naturally because failures do not
  arrive in lock-step. A global retry budget (retries capped at ~10% of traffic) is a production
  addition — it is listed in §9 rather than claimed here.

### 4.4 Partial outages

| Failure | What breaks | What the platform does | What the tenant sees |
| --- | --- | --- | --- |
| One channel's provider down | That channel's calls | Breaker opens, jobs delayed and requeued, other channels keep sending | One channel paused; retry queue grows in the detail view |
| RabbitMQ unavailable | Queue and confirms | The feeder and outbox stop publishing; events and due jobs stay in Postgres; workers stop claiming; the relay retries on reconnect | Delivery pauses; outbox lag rises; resumes with nothing lost |
| Redis unavailable | Buckets and dedup | The bucket fails closed: no worker can prove the platform-wide rate, so no call is made; the message is redelivered rather than failed, and delivery resumes when Redis does | Delivery pauses; nothing is lost or double-sent |
| Postgres primary lost | Writes | API answers `503` with `Retry-After`; replica promoted; in-flight attempts retried | Brief refusal, then normal service; no lost jobs |
| Read replica lag | Dashboard reads | Dashboard shows slightly stale counts; job rows stay authoritative | Counters lag by seconds |
| Worker crashes mid-call | One job | RabbitMQ redelivers the unacked message; the claim and the unique key prevent a second send | Nothing, unless the provider already accepted (§4.1) |
| One availability zone lost | A fraction of pods | Stateless API and workers reschedule; the primary is the single point | Degraded capacity while the primary fails over |
| Outbox relay stops | Every event downstream | Lag alert; events stay in the table and publish when the relay returns | Dashboards and metrics lag; deliveries continue |

### 4.5 Replay runbook

1. Inspect the dead-letter queue filtered by provider and campaign.
2. Confirm the provider is healthy — replaying into an open circuit would fail again.
3. Replay in bounded batches, idempotently; attempts are appended, never overwritten.
4. The campaign counter recounts from job statuses, so a replay does not double-count `sent`.

`POST /campaigns/{id}/retry-failures` (FR-10) is the tenant-facing version of the same operation,
scoped to one campaign and one tenant.

---

## 5. Data strategy

### 5.1 Rows are the system of record

The queue is transport; the database is truth. That single decision removes a class of failures:

- A queue message lost, duplicated or delivered out of order cannot change the outcome — the row's
  status decides.
- A crash between "provider accepted" and "message acked" is recoverable, because the attempt row and
  the job state live in the same database.
- Replay, reporting and support all read the same tables; there is no second truth to reconcile.

### 5.2 Schema and access paths

The built schema (`apps/api/prisma/schema.prisma`) is the minimum the requirements name:

| Table | Holds | Key access path |
| --- | --- | --- |
| `tenants` | Company, timezone, monthly message limit, remaining credits | by `id` / `slug` |
| `campaigns` | Channel, template, schedule, status, recipient/sent/failed counters | `(tenant_id, status)`, `(tenant_id, created_at)` |
| `recipients` | The uploaded row: recipient id, email, phone, timezone | unique `(campaign_id, recipient_id)`, `(campaign_id, tenant_id)` |
| `notification_jobs` | The delivery unit: status, retries, schedule, idempotency key, feed shard | `(tenant_id, status)`, `(campaign_id, status)`, `(shard, status, scheduled_at)` for due work, `(recipient_id)` for the cascade |
| `delivery_attempts` | Every provider call: attempt, provider, outcome, response | unique `(job_id, attempt)` |

Three choices in that model are load-bearing:

- **`(shard, status, scheduled_at)` on jobs** turns "what is due on my partition" into a range scan
  instead of a table scan; the feeder's whole throughput depends on it, and the leading shard column
  is what lets more than one feeder work the table without fighting.
- **A unique `idempotency_key`** is the actual guarantee behind §4.1 — the database, not the
  application, refuses a second job for the same message.
- **Denormalised campaign counters** keep list and detail queries off the job table. At ten million a
  day the alternative is aggregating millions of rows per dashboard request.

### 5.3 Partitioning and retention

At 22.5M rows a day, unbounded tables become the problem in about a month:

- `notification_jobs` and `delivery_attempts` are **range-partitioned by month**. Claims and queries hit
  the current partition; indexes stay small enough to stay in memory.
- **Retention:** attempts 30 days, jobs 90 days. Both are dropped at partition granularity — a
  `DROP TABLE` on a partition instead of a `DELETE` of millions of rows and the vacuum that follows.
- **Archival:** a partition is exported to Parquet in object storage before it is dropped, so history
  survives for audits and for the support question about last quarter.
- **Tenant deletion** cascades through the schema and removes that tenant's archived partitions in the
  same operation, so a "delete my data" request is complete rather than partially honoured.

### 5.4 Reads, writes and the replica

- Writes take the primary; the ingest path batches them so the primary spends its time on real work.
- Dashboard reads (list, detail, aggregates) go to a **read replica**, so a large send's write load
  does not slow the screen an operator is watching.
- The counter update is part of the same transaction as the status change, which keeps the replica
  seconds behind instead of reconstructing totals from jobs.

### 5.5 Deduplication and suppression

Two rules need stores that are not the job table:

- **Suppression list** (FR-25): an opted-out recipient is `SKIPPED`, not `FAILED`; the check happens
  before a job is enqueued. Stored per tenant, indexed by the recipient's channel address.
- **Five-minute dedup** (FR-29): an exact message repeated within five minutes is `DISCARDED`. Redis
  holds the key with a TTL, so the check is one lookup and the data expires itself; the database keeps
  the audit trail of what was discarded.

### 5.6 Backup, restore and the honest gap

Nightly base backups plus continuous WAL archiving give point-in-time recovery, and restore is
rehearsed because an untested backup is a hope, not a plan. What is deliberately not built:
cross-region replication. The trigger to add it is a stated regional SLA — and then the failure modes
change again, which is why it is not hand-waved into the current design.

---

## 6. Observability

The requirement names five signals. Each has a source, a shape and an alert.

| Signal | Metric (label set) | Alert threshold | Question it answers |
| --- | --- | --- | --- |
| Throughput | `notifications_sent_total{tenant,channel}` rate over 1m | — (capacity input) | Are we delivering, and how fast? |
| Failure rate | `notifications_failed_total / attempted_total` over 5m | > 25% for 5m | Is a provider (or our code) failing? |
| Retry rate | `retries_total / attempts_total` over 10m | > 30% for 10m | Are we in a retry storm? |
| Queue backlog | depth per channel lane, plus **age of the oldest message** | age > 5 minutes of expected work | Are we falling behind, and for how long? |
| Processing latency | `send_to_sent` p50/p95/p99 | p95 > 2 s | Is the pipeline slow for a single notification? |
| Circuit state | `provider_circuit_open{provider,channel}` | any open > 2m | Which provider is out? |
| Outbox lag | age of the newest unpublished outbox row | > 30 s | Are events stuck before the broker? |

Backlog **age** matters more than depth: a million queued messages with a fast drain is healthy, and
ten thousand with an hour-old head is not.

**Traces.** One trace per notification, rooted at the API request and carried through the job and the
provider call by a `correlationId`. "Why did this recipient not get it?" becomes one lookup instead of
a hunt across three services.

**Logs.** Structured JSON on every line, carrying `tenantId`, `campaignId`, `notificationId`,
`retryCount`, `status` and `correlationId` (FR-18). Phone numbers are masked to their last two digits
and message bodies are never logged (FR-27); the full value exists only in the tenant's own data.

**Alerts are actionable or absent.** Each threshold above maps to a runbook entry: which provider,
which lane, which lever (scale workers, raise the queue bound, drain the DLQ). An alert nobody can act
on trains people to ignore alerts.

**Dashboards.** One operational view (throughput, failure rate, backlog age, circuit states, DLQ
depth) and one capacity view (quota used per account and channel, worker utilisation, database size and
partition ages). The operational view is what on-call opens first; the capacity view decides when to
buy quota.

---

## 7. Security

### 7.1 Identity and tenant scope

- The dashboard authenticates with **OIDC** and holds a short-lived JWT. The tenant is a **claim in
  that token**, never a field the client can choose.
- Service-to-service calls use hashed API keys, scoped per tenant.
- Every request context carries the tenant; every repository call takes it from the context, so a
  handler cannot "forget" the tenant because it never receives one to forget.

### 7.2 Isolation in three layers

1. **Application:** queries are scoped by `tenant_id` from the context; a missing scope is a bug the
   tests catch, not a leak a customer reports.
2. **Database:** **row-level security** on every tenant table, keyed to a session variable set from the
   token. A query that forgets its `WHERE` returns nothing rather than another tenant's rows.
3. **Behaviour:** a cross-tenant identifier answers **404, not 403** — existence itself is not leaked.

The test that matters is negative: a request authenticated as tenant A asking for tenant B's campaign
id must return 404 with no data in the body, and the API suite asserts it.

### 7.3 API protection

- Per-tenant and per-IP rate limits at the gateway; the upload endpoint carries an explicit body-size
  cap and a row-count limit so one request cannot exhaust a worker.
- Schema validation on every body and every CSV row; malformed rows are rejected with a line number
  rather than written half-parsed.
- CORS restricted to the dashboard origin, and a WAF in front for the obvious classes of traffic.
- Errors are shaped: a client gets a code and a message, not a stack trace or a SQL fragment.

### 7.4 Data protection

- **Masking** of PII in logs, traces and error payloads (FR-27) — the default is "do not log the
  value", with masking as the fallback when a value is genuinely needed.
- **Encryption** in transit (TLS everywhere, including to the provider) and at rest (database volumes
  and object storage).
- **Retention** as a security control, not only a cost one: data that has aged out cannot leak.
- **Tenant deletion** is complete: cascade in the database, partitions dropped, archives removed.

### 7.5 Supply chain and operations

- Dependencies pinned, `npm audit` and image scanning in CI, images built multi-stage and run non-root
  (already true in this repo).
- Secrets from the environment or a secret manager, never baked into an image or a repository.
- Least-privilege database roles: the API writes, the dashboard read path uses a read-only role, and
  migrations run with a separate role.
- The outbox and delivery attempts form an audit trail: who created a campaign, when it sent, what the
  provider answered.

---

## 8. Decisions at a glance

| Decision | Alternative rejected | Why this one |
| --- | --- | --- |
| Postgres rows as the system of record, RabbitMQ for work | Kafka as the backbone | One truth, far less to operate at this scale; replay and support read the same tables |
| Feed the queue in waves from the due-jobs index | Publishing a whole campaign at once | Broker memory and restart cost stop depending on campaign size |
| Transactional outbox with publisher confirms | Publishing inside the request | A crash after commit cannot drop an event |
| At-least-once plus idempotency keys and conditional claims | Trying for exactly-once in the application | Exactly-once end-to-end is not achievable against providers; the database enforces the part that is |
| Circuit breaker plus delayed requeue | Failing fast and marking jobs failed | An outage should delay a campaign, not destroy its remaining recipients |
| A separate retry lane with a budget | One queue for everything | A failing provider degrades one lane, not the platform |
| Redis for buckets and dedup only | Redis as the queue | A cache must not be the place a message survives |
| Monthly partitions with drop-based retention | Delete statements and vacuum | Retention becomes an operation instead of a workload |
| Denormalised campaign counters | Aggregating jobs per request | List and detail stay fast at millions of rows |
| Stateless API, separate worker process | One process doing both | Delivery scales on provider quota; the API scales on requests |
| Isolation in three layers (context, RLS, 404) | One scoped repository layer | Defence in depth: a single missed `WHERE` is not a breach |

---

## 9. Known limitations

Stated here so they are not discovered later:

1. **Duplicate window** — a crash between provider acceptance and the attempt commit can produce one
   duplicate; the simulated provider's idempotency key closes it (§4.1). A real provider without
   key support reopens it, which is a provider contract decision, not a queue one.
2. **Single Postgres primary** — a failover is a short outage, and the design accepts that at this
   scale rather than claiming active-active.
3. **The demo provider is the bottleneck** — the simulated provider's 100/min cap is real in this
   build; throughput tests measure the queue and worker pipeline, not provider quota, and the
   difference is called out wherever a number is quoted.
4. **Scheduling is a plan, not a promise** — a 2M campaign's finish time depends on available quota;
   the platform reports the estimate instead of silently accepting a six-hour send as five minutes.
5. **Cross-region is not designed** — multi-region changes the consistency story substantially, and
   pretending otherwise in a diagram would be the dishonest option.
6. **The broker is a single logical cluster** — one RabbitMQ cluster in one region; quorum queues
   survive a node, not the loss of the cluster. Making the broker multi-region is a bigger decision
   than this build needs.
7. **No global retry budget** — retries are bounded per message (five attempts) and separated from
   fresh traffic by their own lane, but a platform-wide cap on retry volume (roughly 10% of traffic,
   §4.3) is not implemented. Under a wide provider outage the retry lane grows instead of being
   throttled.
8. **One relay** — the outbox relay publishes a batch and marks it; two relays running at once would
   publish duplicates. Events are idempotent for a consumer that deduplicates on `eventId`, and one
   relay per database is the deployment assumption.
