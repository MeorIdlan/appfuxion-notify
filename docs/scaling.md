# Scaling to a two-million-recipient campaign

This is the implementation-level answer to FR-31: what the platform does when one campaign carries
two million recipients, where the time actually goes, and which part of the system is allowed to
slow down. The system design (`docs/system-design.md` §3) states the architecture; this document
states the plan the code follows, with the number behind every claim.

Companion document: `docs/scaling-benchmark.md`, for the measurements on this host.

## 1. The constraint, in one table

The provider accepts 100 requests per minute per account per channel. Everything else in this
document follows from that number.

| Quantity | Calculation | Result |
| --- | --- | --- |
| One account, one channel | given | 100/min |
| 2M on one account, one channel | 2,000,000 ÷ 100 | 20,000 min = **333 h ≈ 13.9 days** |
| 2M on three channels in parallel | 2,000,000 ÷ 300 | ≈ **4.6 days** |
| 2M on ten accounts, one channel | 2,000,000 ÷ 1,000 | ≈ **1.4 days** |
| 2M delivered in 30 minutes | 2,000,000 ÷ 30 | 66,667/min ≈ **667 account-equivalents** |

Two consequences, and they are the whole strategy:

1. **The platform is not the bottleneck.** Its own feed-and-persist path is measured at hundreds of
   messages per second on one worker (`docs/scaling-benchmark.md`), one to two orders of magnitude
   above a single account's quota. Adding application replicas does not make a campaign finish
   sooner - more provider accounts or more channels do.
2. **A 2M campaign must be stated, not forced.** The platform tells the customer when the campaign
   will finish (`metrics.estimatedFinishAt`) and refuses work it cannot drain (`429` with
   `Retry-After`), instead of accepting 2M jobs and letting them age invisibly.

## 2. The path of one campaign

Each stage, its mechanism, and the setting that bounds it. Numbers marked *measured* come from the
benchmark; the rest are the configured bounds.

| Stage | Mechanism | Bound | Where the time goes |
| --- | --- | --- | --- |
| **Upload** | Streamed multipart CSV → `csv-parse`, one row at a time, 500-row batches to the database | memory is flat; the parser pauses when writes pause | *measured* **2.2–2.4 k rows/s** → **~15 min** for 2M rows |
| **Persist** | Multi-row `createMany` for recipients and jobs, counters on the campaign row, outbox row per batch | 2M ÷ 500 = **4,000 transactions** (8,000 statements for recipients + jobs) | part of the same 15 minutes; the write path, not the parser, is the cost |
| **Feed** | Lease due jobs with `FOR UPDATE SKIP LOCKED` in waves of `DELIVERY_FEED_BATCH` (200), publish with confirms | broker holds a wave, never a campaign | *measured*: the broker never passed ~5,500 messages and the queue ceiling was never reached |
| **Deliver** | Worker claims conditionally, runs the rule engine, calls the provider inside the shared bucket | **100/min per account per channel** | *measured* 57 msg/s per worker at the default prefetch, 113 ms of platform work per message; 13.9 days for 2M on one account, one channel |
| **Report** | Counters move in the outcome's transaction; a sweep closes the campaign; the detail screen polls | read load on the primary | constant per message |

### 2.1 The wave, not the flood

The feeder never publishes a campaign. It leases a batch of due jobs, publishes those, and waits.
The broker therefore holds minutes of work, not days: a broker restart re-delivers a small window,
memory is bounded by the batch size, and a queue that stops draining is a signal rather than a
silent landfill. This is the single most important property for a 2M campaign, and the sections below
build on it: they make the work scale sideways (§3) and make it stop when it should (§4).

## 3. Partitioning: campaign-affine shards

One feeder process cannot be the answer to 2M, and two feeder processes over one global order
mostly find each other's locked rows. The job table gains a `shard` column:

```
shard = md5(campaignId)[0..6] % 16
```

- **Campaign-affine.** A campaign's jobs all live in one shard, so when the feed is split across
  several feeder processes, a 2M campaign occupies a disjoint slice of the feed and the other shards
  keep serving other campaigns. Fairness at 2M is about not letting one campaign's backlog sit in
  front of everyone else's work. This fairness is **deployment-dependent**: with the default single
  feeder (`DELIVERY_FEED_INSTANCES=1`) one process leases one global due-time order, so a single
  large campaign can still delay everyone else. Per-tenant fairness is explicitly not implemented
  (§7).
- **Fixed at 16.** The shard count is a code constant, not an environment variable: it is baked into
  the index and into every stored row. Changing it is a migration and a backfill, deliberately.
- **Selection by deployment.** A process takes the shards where `shard % DELIVERY_FEED_INSTANCES =
  DELIVERY_FEED_INSTANCE`. One instance (the default) takes all sixteen and behaves exactly as
  before; four instances take four each and never touch each other's rows.
- **Indexed.** `(shard, status, scheduledAt)` replaces the two global due-time indexes, so a lease is
  an index range per shard, ordered by due time, with `SKIP LOCKED` doing the coordination.
- **Written at ingest, not derived on read.** The campaign repository writes the shard with the job,
  and the migration backfills existing rows with the same expression, so a database that predates the
  column is correct the moment it is migrated (the test suite asserts the two agree).
- **Validated at boot.** An instance index outside `0..instances-1`, more instances than shards, or a
  fractional count is refused with both numbers named: an overlapping or unserved assignment is a
  deployment mistake, not a degraded mode.

The cost is one `smallint` per job row and one wider index. The benefit is linear feeder scaling and
a fairness unit that matches the thing that actually gets big: one campaign.

## 4. Back-pressure: four valves, in order

A queue is a buffer, and a buffer hides a mismatch. Each valve below is placed where the mismatch
would otherwise become invisible.

### 4.1 The upload stream

The CSV is parsed as it arrives. When the write path slows, the parser stops reading and the socket
does the rest — the client sees a slow upload, not a growing heap. No extra machinery; this is why
the ingest path streams.

### 4.2 The feeder's high-water mark

Before leasing, the feeder reads each channel queue's depth (a passive declare on the connection it
already holds). At or above its high-water mark that channel is closed to it; below
`DELIVERY_QUEUE_LOW_WATER` (1,000) it reopens. The gap is hysteresis: a feeder that reacted to every
message would oscillate at the line.

The mark itself is not a fixed count any more. It is derived from **the rate the feeder actually
sustains** over a fifteen-second window and the lease: `rate × leaseMs × DELIVERY_QUEUE_BACKLOG_SAFETY`
(0.8), clamped between `lowWater + feedBatch` and the queue ceiling. The reason is the benchmark: a
fixed 5,000 was 45 seconds of work at 110/s but 87 seconds at 57/s, and a backlog longer than the
60-second lease means the feeder hands out work whose lease expires before it is consumed. Keeping
the backlog at a fraction of a lease is what stops that, whatever the rate turns out to be. With no
rate measured yet (a cold start), the configured `DELIVERY_QUEUE_HIGH_WATER` applies.

The closed channel is then **left out of the lease query**, not leased and released. That detail
matters more than it looks: the due rows ordered by `scheduledAt` are the oldest work, so a paused
channel's backlog would sit at the head of every batch, be leased, be released, and starve the
channels that can actually take work. Filtering at the source is what makes "paused" mean paused.

If the depth cannot be read (a transient passive-declare failure), the feeder keeps feeding: the
publish will fail loudly if the broker is really gone, and refusing all work over one bad read would
turn a blip into an outage.

### 4.3 The broker's hard ceiling

Delivery queues declare `x-max-length` (20,000) with `x-overflow: reject-publish-dlx`. If every
valve above fails, the broker refuses the excess and dead-letters it rather than growing until it
dies. The feeder treats a refused publish as back-pressure: release the batch, back off, retry.

Because RabbitMQ will not redeclare a queue with different arguments, the queue names carry a
topology version (`delivery.email.v2`). The old queues are drained by the workers still running the
previous release and then deleted by an operator — a runbook step, stated rather than assumed.

### 4.4 The door: `429` with a number

`POST /campaigns` counts the tenant's in-flight jobs (`PENDING`, `PROCESSING`, `DELAYED`) before it
creates anything. If draining that backlog at the configured capacity would take longer than
`DELIVERY_MAX_BACKLOG_MINUTES` (20,160 = 14 days at one account, one channel), the API answers
`429` with `Retry-After`. The tenant gets a decision and a time, not a campaign that quietly rots.

### 4.5 The worker: a rate limit is not an error

A worker that cannot obtain a token inside its budget used to throw, be nacked, and be redelivered
immediately — a spin that consumed the broker and the CPU while the quota was the only thing that
mattered. It now claims the job and defers it (`DELAYED`, `scheduledAt` = now + what the limiter said
the next token would take, clamped between one second and fifteen minutes). The work goes back to the
database, the broker drains to its low-water mark, and the feeder brings the job back when it is due.
Nothing is lost, nothing spins, and the deferral costs one row update instead of a redelivery.

## 5. Capacity plan

| Component | One account, one channel | 10 accounts, one channel | Why |
| --- | --- | --- | --- |
| API replicas | 1–2 | 2 | HTTP is thin; ingest is the only heavy request |
| Delivery workers | 1 | 2–4 | the quota caps useful concurrency; workers idle behind it |
| Feeder instances | 1 | 2 | one feed pass of 200 jobs covers 2 minutes of quota |
| Postgres | one primary | one primary + read replica | claims and outcome writes are the write path; the dashboard reads move |
| RabbitMQ | 3-node quorum | 3-node quorum | quorum queues already tolerate one node loss |
| Redis | 1 | 1 (sentinel when it matters) | token buckets and dedup keys only |

The numbers that justify "1-2 workers": one worker persists an outcome in a handful of statements
and waits on a 50-200 ms provider call; the quota allows fewer than two calls a second.
`docs/scaling-benchmark.md` pins the actual figure.

## 6. Failure at 2M

| Failure | What happens | Why it is safe |
| --- | --- | --- |
| A worker dies mid-call | the job sits `PROCESSING`; the feeder's recovery sweep returns it to `PENDING` after `DELIVERY_PROCESSING_TIMEOUT_MS` | the claim is conditional, so the redelivery sends once |
| The broker restarts | quorum queues re-deliver the wave; the feeder republishes what was not confirmed | the queue carries ids; Postgres is the record |
| A provider refuses for an hour | the breaker opens, jobs go `DELAYED`, the feeder brings them back when it closes | the retry budget is untouched by a deferral |
| The quota is exhausted | workers defer instead of spinning; the feeder holds work in the database | §4.5 |
| A campaign is bigger than the backlog bound | `429` with `Retry-After` before anything is written | §4.4 |
| Postgres failover | writes fail for the promotion window; feeder and workers retry; outbox holds events | at-least-once with a conditional claim |
| A duplicate delivery | the provider honours the idempotency key; the attempt row records `duplicate: true` | idempotency is the contract, not a hope |

## 7. What the platform deliberately does not do

- **Autoscaling.** Replicas are configured, not elastic. An autoscaler keyed on queue age is an
  operations decision with a cost model, and pretending otherwise in a take-home would be noise.
- **Per-tenant weighted fair queuing.** Shards give fairness between campaigns at the feed layer.
  Weighted shares across tenants need a scheduler and a policy, and the PRD does not ask for one.
- **Table partitioning and archival.** The shard column is the future partition key and the
  retention policy is documented in the system design; neither is implemented here.
- **More provider accounts as a feature.** The account count is one platform setting
  (`DELIVERY_ACCOUNTS_PER_CHANNEL`) that the estimate uses. Real per-tenant credentials are a
  product, not a scaling trick.

## 8. Where each number comes from

| Number | Source |
| --- | --- |
| 100/min quota | `PROVIDER_RATE_LIMIT_PER_MINUTE`, the simulated provider's contract (FR-11) |
| bucket rate | refills at `DELIVERY_RATE_LIMIT_PER_MINUTE − DELIVERY_RATE_LIMIT_BURST` (95/min), capacity `DELIVERY_RATE_LIMIT_BURST` (5), shared across workers via Redis |
| accounts | `DELIVERY_ACCOUNTS_PER_CHANNEL` (1), used by the estimate and the backlog bound |
| feed batch | `DELIVERY_FEED_BATCH` (200) |
| feed partition | `DELIVERY_FEED_INSTANCES` / `DELIVERY_FEED_INSTANCE`, over 16 fixed shards (`SHARD_COUNT`) |
| ingest batch | the parser's 500-row batch (`CsvRecipientParser`) |
| queue high/low water | `DELIVERY_QUEUE_HIGH_WATER` (5,000) / `DELIVERY_QUEUE_LOW_WATER` (1,000) |
| queue ceiling | `DELIVERY_QUEUE_MAX` (20,000) |
| queue safety factor | `DELIVERY_QUEUE_BACKLOG_SAFETY` (0.8), the fraction of a lease the queue may hold |
| backlog bound | `DELIVERY_MAX_BACKLOG_MINUTES` (20,160) |
| ingest and delivery throughput | `docs/scaling-benchmark.md`, printed by `tools/benchmark/` |

Anything in this document that is not in that table is arithmetic over it.
