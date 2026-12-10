# Engineering notes

**Appfuxion take-home · Part 0**

This document is written last, after every other part of the build, so it reflects what was actually
built rather than what was planned. It is the "why" behind the repository: the decisions and their
tradeoffs, how the system scales, the failure modes that were designed for, the limitations that are
still there on purpose, what would change before production, and where AI assistance was used.

The companion documents are the detail. The requirements are [`docs/prd.md`](docs/prd.md); the
architecture and its written explanation are [`docs/system-design.md`](docs/system-design.md) (Part 5)
and [`docs/domain-model.md`](docs/domain-model.md); the scaling plan and its measurements are
[`docs/scaling.md`](docs/scaling.md) and [`docs/scaling-benchmark.md`](docs/scaling-benchmark.md)
(Part 4); the dashboard is [`docs/frontend.md`](docs/frontend.md) (Part 1). Where a decision is made
here, the section below says what was rejected and what would change the call.

---

## 1. Architecture decisions and tradeoffs

### 1.1 One language, not the preferred one

The assessment _prefers_ Java Spring Boot for the backend. This repository is **NestJS on TypeScript**,
deliberately. The reason is a product of the whole stack: the API, the operations dashboard and the
shared domain package are all TypeScript, so the domain vocabulary — channels, status values, the
transition table — is one package (`packages/shared`) compiled once and consumed by both sides, and the
two bounded contexts of the API import a shared kernel with no duplicate, drift-prone re-declaration of
the same rules.

The tradeoff is explicit. Spring Boot is the ecosystem default the grader expects to see; choosing
NestJS means the assessment's example libraries (Bucket4j, Resilience4j, Flyway, Kafka) cannot be used
as named. Every one of them is reimplemented in the repo rather than imported, which is more work and
more surface to review, in exchange for a single language across the deliverable and patterns the
candidate can defend in depth. The mapping is stated in `docs/system-design.md` §1.2, and the
guarantees survive the translation: a Redis Lua token bucket instead of Bucket4j (shared across
replicas, which the in-process library cannot do), an in-process circuit breaker per provider and
channel instead of Resilience4j, Prisma migrations instead of Flyway, and RabbitMQ instead of Kafka.

### 1.2 Postgres is the truth; the queue is transport

The single most consequential decision: **a job is a row, and the queue carries only job ids.** The
system of record for every notification is `notification_jobs` in Postgres; RabbitMQ is a work queue
that moves ids, not messages. This removes a whole class of failures by construction:

- A queue message that is lost, duplicated or delivered out of order cannot change the outcome — the
  row's status decides.
- A crash between "the provider accepted" and "the message was acked" is recoverable, because the
  attempt row and the job state live in the same database.
- Replay, reporting and support all read the same tables; there is no second truth to reconcile.

The alternative — treating the broker as the source of truth (Kafka as the backbone) — was rejected:
at this volume it buys offset management and a scheduler for delayed retries, and it makes replay and
the support question "did this recipient get it?" a hunt across two systems. The trigger to revisit is
several independent consumers (analytics, billing, webhooks) where the log itself is the product, at
which point the events are mirrored onto the log rather than the job being moved onto it.

### 1.3 At-least-once, made effectively once

Exactly-once end-to-end is not achievable against a real provider — a process can die after the vendor
accepted the call and before the outcome commits, and no amount of application care closes that
window. The design therefore claims **at-least-once, made effectively once**, and puts the part that
_must_ be correct in the database where it is enforced rather than hoped for:

- A unique `idempotency_key` (`hash(tenant, campaign, recipient, channel, template)`) means a replayed
  upload cannot create a second job for the same message.
- A worker claims with `UPDATE … WHERE status = 'PENDING' RETURNING`; a racing second worker gets no
  row.
- Each attempt is a row under a unique `(job_id, attempt)`, so a retry that runs twice is refused by
  the database, not delivered twice.
- The same key travels to the provider as its `Idempotency-Key`; the simulated provider honours it
  through a partial unique index, which closes the one residual window for this build (see §4).

### 1.4 A modular monolith, not microservices

The API is one NestJS application with two bounded contexts — **Campaign Management** and
**Notification Delivery** — and a shared kernel, communicating only through domain events written to an
outbox table in the same transaction as the state change. The seam that matters for scaling (the API
writes rows; workers call providers) already gives independent scaling, so separate deployments were
rejected as network hops without capacity. Contexts talk through domain events and the shared kernel;
the one deliberate exception is the campaign context reading the delivery context's rate-limit
configuration (rate, accounts, backlog bound) for its backlog door and finish-time estimate — a config
read, not a domain coupling. The full aggregates, value objects and event catalogue are in
`docs/domain-model.md`.

### 1.5 The transactional outbox

Every state change and its event are written in one transaction (`INSERT campaigns …` plus
`INSERT outbox_events …`), and the relay publishes with publisher confirms, marking the row PUBLISHED
only after the confirm. "Commit but crash before publish" and "publish but crash before commit" both
become non-events. This is the mechanism behind the API's "never call a provider" rule: the API turns a
request into rows and events, and a separate delivery path turns events into sends.

### 1.6 The rule engine is a pipeline, not scattered conditionals

The four business rules (global suppression, quiet hours, credit check, deduplication) run through one
ordered `RuleEngine` with two pipelines — one for ingest, one for the worker — so a rule is a small
pure function with a store, not a conditional buried in a controller. Two of the rules depend on
decisions that matter and are stated plainly in §4: the credit check's concurrency caveat, and the
dedup rule's fail-open choice.

---

## 2. How the system scales

The short version is one number: the simulated provider accepts **100 requests per minute per account
per channel**, which is 144,000 a day. Ten million notifications a day is therefore a _quota_ problem —
roughly 70 account-equivalents per channel — before it is a compute problem. The architecture scales
provider accounts and workers, not API replicas, and the measured numbers say the platform is not the
constraint at any realistic account count (`docs/scaling-benchmark.md`).

The path of a two-million-recipient campaign is the demonstration (FR-31):

1. **Upload streams.** `POST /campaigns` reads the multipart CSV row by row through `csv-parse`; the
   request never buffers the file. Measured ingest is **2.2–2.4 k rows/s**, so two million rows is
   about fifteen minutes on a containerised development host, with flat memory.
2. **Persist in batches.** Rows go in 500-row transactions that also append the jobs; campaign counters
   live on the campaign row, so nothing aggregates jobs later.
3. **Feed the queue in waves.** A feeder leases due jobs on the `(shard, status, scheduled_at)` index in
   batches of 200 and publishes with confirms, at the rate the quota allows. The broker holds minutes
   of work, never a campaign's worth, so memory and restart cost do not depend on campaign size.
4. **Deliver behind the bucket.** Workers claim by channel and call the provider inside a Redis token
   bucket (atomic Lua check-and-decrement, shared across replicas and failing closed).
5. **State the finish time, not the hope.** `GET /campaigns/:id` reports `estimatedFinishAt` from the
   work still queued and the capacity the platform may spend, and `POST /campaigns` refuses work it
   cannot drain with `429` + `Retry-After` (FR-33).

Fairness at scale is **campaign-level, not tenant-level**. A campaign's jobs all share one
**campaign-affine shard** (`md5(campaignId)` over 16 fixed shards), so when the feed is split across
several feeder processes, one campaign occupies a disjoint slice of the feed and the other shards keep
serving other campaigns. Two things this build does _not_ do, and says so plainly: the token bucket is
**per channel** (the provider's quota, FR-16), not per tenant, and the default single feeder leases one
global due-time order, so a two-million-recipient campaign can still sit at the head of the feed and
delay other tenants. Per-tenant fairness is a known limitation (§4), not a shipped feature.

Back-pressure is applied at four places, because a queue is a buffer and buffers hide trouble: the CSV
stream pauses when the write path slows; the feeder's high-water mark (derived from its measured rate
and the lease, so a backlog never outlives a lease) closes a channel above its mark; the broker's
`x-max-length` (20,000, with `reject-publish-dlx`) is the hard ceiling; and the door is `429` with a
number. The measured delivery rate is **57.5 messages/s per worker at the default prefetch and 256 at
prefetch 32**, with roughly **113 ms of platform work per message** — one worker already outruns a
single provider account by 34×, so the sizing rule is about one worker per hundred accounts.

---

## 3. Failure scenarios considered

The design starts from the premise that the provider fails 15–25% of the time _by design_, so "down" is
the same machinery at a higher rate. Each scenario below was designed for, and most are covered by a
test or a measured run; the residual ones are named in §4 rather than hidden.

| Failure                                  | What the platform does                                                                                                                                                                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Provider down or degraded                | A per-channel, per-provider circuit breaker opens after consecutive retryable failures and stops calls for 30 s; jobs are deferred as `DELAYED`, not failed, and each channel is a bulkhead, so an email outage does not stop SMS or push. |
| Retry storm (correlated retries)         | Exponential backoff (30 s doubling, capped at 30 min, five attempts) on a separate per-step delay lane, so healthy traffic stays ahead of the retry backlog; only 5xx / timeout / 429 are retried, never a 4xx.                            |
| RabbitMQ unavailable                     | The feeder and outbox stop publishing, events and due jobs stay in Postgres, workers stop claiming, and everything resumes on reconnect with nothing lost.                                                                                 |
| Redis unavailable                        | The token bucket fails closed — no worker can prove the platform-wide rate, so no call is made; messages are redelivered, not failed or double-sent.                                                                                       |
| Postgres primary lost                    | API answers `503` with `Retry-After`, the replica is promoted, and the outbox holds events; no jobs are lost.                                                                                                                              |
| Worker crashes mid-call                  | RabbitMQ redelivers the unacked message; the conditional claim and the unique key prevent a second send — unless the provider already accepted, which is the one documented window (§4).                                                   |
| Outbox relay stops                       | Events stay in the table with a lag alert and publish when the relay returns.                                                                                                                                                              |
| A campaign bigger than the backlog bound | Refused at the door with `429` before anything is written.                                                                                                                                                                                 |

The replay path — dead-letter inspection, replay in idempotent batches, and a counter recount — is the
runbook, and `POST /campaigns/{id}/retry-failures` (FR-10) is the tenant-facing version of the same
operation. The full matrix, including partial outages, is `docs/system-design.md` §4.

---

## 4. Known limitations

Stated here so they are discovered here, not in review:

1. **The duplicate window.** A crash between "the provider accepted" and "the attempt row committed"
   can produce one duplicate send. The simulated provider's idempotency key closes it in this build;
   a real provider without key support reopens it, which is a provider-contract decision, not a queue
   one. This is the honest gap behind "at-least-once, made effectively once" (§1.3).
2. **The credit check's concurrency caveat.** The monthly message count is a **per-upload snapshot**:
   two concurrent uploads can both read the same `usedThisMonth` and pass the monthly-limit check. The
   **credit balance is exact** — it is decremented in the upload's final transaction with a conditional
   `remainingCredits >= billable` guard, and an upload that loses that race rolls back whole. So credits
   are atomic and monthly usage is eventually checked, not serialised.
3. **The dedup rule fails open.** If Redis (the dedup store) is unavailable, the rule logs
   `rules.dedup.unavailable` and allows the send rather than dropping a legitimate message. The job's
   own idempotency key still prevents replay of the same job, so the narrow duplicate window is the
   safer loss than a silent non-delivery.
4. **Single Postgres primary.** A failover is a short outage, and the design accepts that at this
   scale rather than claiming active-active.
5. **The simulated provider is the bottleneck.** Its 100/min cap is real in this build; the throughput
   measurements deliberately raise the quota so they measure the platform's pipeline, and the
   difference is called out wherever a number is quoted.
6. **Scheduling is a plan, not a promise.** A two-million campaign's finish time depends on available
   quota; the platform reports the estimate instead of accepting a send it cannot deliver.
7. **No global retry budget.** Retries are bounded per message and separated from fresh traffic by
   their own lane, but a platform-wide cap on retry volume (~10% of traffic) is not implemented; under
   a wide outage the retry lane grows instead of being throttled.
8. **One outbox relay.** Two relays running at once would publish duplicates; events carry an
   `eventId` for a consumer to deduplicate on, and one relay per database is the deployment assumption.
9. **Authentication is a seam, not yet an implementation.** The tenant is the `x-tenant-id` header
   until OIDC lands; no route accepts a tenant from body or query, and the header is the exact point
   the OIDC claim replaces. This is a deliberate deferral, not an oversight: authentication sits
   under the assessment's _optional_ enhancements rather than a track requirement, and the isolation
   that _is_ required (NFR-2) is already enforced and tested — every query is tenant-scoped from
   context, and a cross-tenant request answers **404, not 403**.
10. **No table partitioning or archival, and no autoscaling.** The shard column is the future
    partition key and the retention policy is documented; neither is implemented, and replicas are
    configured, not elastic (`docs/scaling.md` §7).
11. **Dashboard metrics are single-valued, not a time series.** The throughput chart plots the samples
    the screen observes and says so; a server-side series endpoint is the follow-up. FR-5 as written
    is met — the detail view already shows throughput, error breakdown and retry-queue size — so this
    is a refinement of the chart's _history_, not a missing requirement.
12. **No per-tenant fairness.** Fairness is campaign-level (the shard), and the rate bucket is
    per-channel. With the default single feeder and one shared per-channel bucket, one tenant's
    two-million-recipient campaign can hold the feed and the quota ahead of another tenant's
    transactional message. Per-tenant weighted fair queuing is a scheduler plus a policy and is out
    of scope (`docs/scaling.md` §7); the honest behaviour today is "a large campaign delays a small
    tenant", which the backlog door bounds but does not prevent.
13. **The provider endpoints are open.** `POST /provider/{channel}/send` is the worker's HTTP boundary
    to the simulated vendor and carries no authentication, because a real provider contract would
    authenticate at that seam with its own keys. In this build it is reachable wherever the API is;
    it is not a tenant API and is documented here rather than silently treated as one.
14. **Upload progress covers parsing, not the network upload.** FR-2 asks for upload progress; the
    dashboard's bar tracks the browser's CSV read and validation, while the multipart transfer and
    server ingest show only a "Creating…" state. Real upload progress needs an `XMLHttpRequest` upload
    (fetch has no upload-progress events) and is the follow-up.

---

## 5. What would change in production

This is a repository, not a hosted service, so nothing here is deployed. The list below is the gap
between "passes the assessment" and "runs ten million a day in production", in the order it would be
worked:

1. **Real authentication and tenant scope.** Replace the `x-tenant-id` header with an OIDC identity
   provider, a short-lived JWT carrying the tenant as a claim, and service-to-service API keys scoped
   per tenant. Row-level security on the tenant tables would back the application-layer scoping, so a
   query that forgets its `WHERE` returns nothing rather than another tenant's rows.
2. **Real provider contracts.** Replace the simulated provider with real vendors, and negotiate
   idempotency-key support into each contract — or accept the duplicate window (§4) and budget for
   it explicitly. Multiple provider accounts per channel become a real configuration surface
   (`DELIVERY_ACCOUNTS_PER_CHANNEL` is already the knob the estimate reads).
3. **Table partitioning and retention.** `notification_jobs` and `delivery_attempts` partitioned by
   month, dropped at partition granularity, and archived to object storage before drop — so retention
   is an operation, not a `DELETE` of millions of rows and the vacuum that follows.
4. **A global retry budget.** Cap retry volume at a fraction of traffic so a wide provider outage
   degrades one lane instead of growing the retry queue without bound (§4).
5. **Autoscaling on queue age.** Scale delivery workers and feeder instances on the age of the oldest
   queued message, not on CPU — the platform is I/O bound and provider-bound.
6. **Observability to a real stack.** The structured logs, the five metrics and the correlation id
   already exist; production would ship them to a metrics store and tracing backend, and add the two
   dashboards (`docs/system-design.md` §6) plus the alerts that map to runbook entries.
7. **A server-side metrics time series** so the dashboard's throughput chart is history, not the
   samples one screen happened to observe, and URL-synced filters so a view is shareable.
8. **Multi-region, only with a stated SLA.** Cross-region changes the consistency story substantially;
   it is deliberately not hand-waved into the current design.

Each of these has a trigger, not just a place on a wish list — the thing that would make it necessary
is named in the companion documents, which is how "known limitation" stays honest instead of becoming
a euphemism for "not done".

---

## 6. AI assistance

AI assistance was used across the build, under a human-owned process. The division of labour was
deliberate and is disclosed here rather than implied.

- **Human-owned (the candidate):** interpreting the assessment into requirements and acceptance
  criteria (`docs/prd.md` and the Trello backlog); the product and architecture calls — the choice of
  NestJS over Spring Boot, the "Postgres is the truth / queue is transport" decision, and the
  at-least-once-plus-idempotency stance; scoping decisions (which parts to attempt, what to descope);
  reviewing every change; and the submission hygiene (removing process artifacts and the private
  notes from the published history).
- **AI-assisted (an AI coding agent, driven through a gated Trello workflow):** scaffolding the
  monorepo and the NestJS and React apps; implementing the campaign API, the delivery engine, the rule
  engine and the dashboard against the human-approved design; writing the unit, integration and
  end-to-end tests; drafting the documentation (the system design, scaling plan, domain model and
  frontend notes) from the human's decisions; and writing the benchmark harness (`tools/benchmark/`)
  whose output the scaling numbers come from.
- **Open Design** produced the two figures (the system-architecture diagram and the benchmark figure);
  they were exported to hand-editable SVG, reviewed, and kept in step with the dashboard's design
  tokens.
- **What AI did not do:** make the load-bearing decisions above, invent acceptance criteria, or mark
  work done. The gates that stop a change from shipping — a failing test suite, a lint or type error,
  an unreviewed diff — were enforced by the process, not delegated.

The point of recording this is not to minimise the assistance but to make the boundary legible: the
judgment calls that a reviewer should scrutinise are the human's, and they are the decisions named in
§1.
