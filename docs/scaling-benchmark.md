# Scaling benchmark: what this host actually does

![Scaling and throughput, measured: ingest at 2.2-2.4 k rows/s, delivery from 58 to 256 messages a second, and 34x headroom over one provider account](diagrams/scaling-benchmark.png)

The figure is the summary; the tables below are the evidence behind it, and every number in both came
out of `tools/benchmark/`'s own output.

Every number below was printed by `tools/benchmark/` on the development host (Windows, podman
containers for Postgres, Redis and RabbitMQ, Node 24). Nothing here is an estimate: the commands,
the settings and the raw samples are recorded, and the analysis says what saturated first.

Reproduce with:

```bash
# from the repo root, with the compose services up and the schema migrated
npm run benchmark -- ingest --rows 200000
npm run benchmark -- delivery --rows 12000 --provider-latency 100 --prefetch 32
```

## 1. Ingest

| Rows | Duration | Rate | Jobs written |
| --- | --- | --- | --- |
| 100,000 | 42.0 s | **2,384 rows/s** | 100,000 |
| 200,000 | 92.8 s | **2,156 rows/s** | 200,000 |

The rate holds within 10% at twice the size, so the per-batch cost dominates rather than a fixed
startup. **A two-million-row upload takes about 15.5 minutes on this host**, not the two minutes the
system design used to claim: the write path is 4,000 transactions of two multi-row inserts, the rule
pipeline and the outbox, and Postgres on a containerised Windows filesystem pays for every one.

The endpoint adds busboy's streaming parse on top, which does not buffer the file; it is a constant
per request, not a rate. The batch is 500 rows (`CsvRecipientParser`); the benchmark's synthetic
stream hands the use case 1,000-row chunks, which is what the endpoint does under a fast upload.

## 2. Delivery

The quota is raised for these runs: 100/min per account is arithmetic, not a measurement
(§3). What is measured is the platform: lease, claim, rules, provider call, persist.

| Rows | Provider latency | Prefetch | Duration | Delivery rate | p50 / p95 (claim→persist) | Peak backlog | Outcome |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 6,000 | 100 ms | 8 (default) | 105.1 s | **57.5 msg/s** | 127 / 151 ms | 5,189 | 6,000 SENT |
| 12,000 | 100 ms | 32 | 80.0 s | **152.2 msg/s** | 203 / 243 ms | 5,491 | 12,000 SENT |
| 12,000 | 5 ms | 32 | 47.9 s | **256.0 msg/s** | 118 / 150 ms | 5,192 | 12,000 SENT |

The line that explains all three: **throughput ≈ prefetch ÷ per-message latency**, and the latency
is mostly the platform.

- 8 ÷ 0.127 s = 63 → measured 57.5
- 32 ÷ 0.203 s = 158 → measured 152.2
- 32 ÷ 0.118 s = 271 → measured 256.0

With the provider at 5 ms the per-message cost is still 118 ms, so **about 113 ms of every delivery
is the platform**: the conditional claim, the rule engine (including a Redis dedup round trip), the
outcome update, the attempt row, the event append and the campaign counter. That is the number to
attack when more provider accounts arrive — batch the claims and persists, or run more workers.

Every seeded job ended `SENT` in every run, and the dead-letter queue stayed empty: nothing was
lost, and nothing was sent twice (the claim plus the idempotency key held).

## 3. The quota, for comparison

| Account-equivalents | Messages/min | Messages/s | Workers at default prefetch (57/s) | Workers at prefetch 32 (152/s) |
| --- | --- | --- | --- | --- |
| 1 | 100 | 1.7 | 0.03 | 0.01 |
| 10 | 1,000 | 16.7 | 0.3 | 0.1 |
| 100 | 10,000 | 166.7 | 2.9 | **1.1** |
| 667 (2M in 30 min) | 66,700 | 1,111 | 19.4 | 7.3 |

One worker already outruns a single account by 34×, and roughly **one worker per 100 accounts** is
the sizing rule at prefetch 32. The platform is not the constraint at any realistic account count;
the provider is.

## 4. What saturated first

Ranked from these runs, which is the order the system is designed to fail in:

1. **The provider quota** (external, unchanged). Every run had 34–91× of platform headroom above a
   single account's 100/min, and the runs did not touch the quota because it was raised.
2. **Worker concurrency × per-message latency.** Doubling prefetch raised throughput 2.6× (57 → 152)
   until the provider latency fell; with a 5 ms provider the same prefetch gave 256/s. The 113 ms of
   platform work per message is what bounds a worker.
3. **The ingest write path**: 2.2k rows/s means a 2M upload is a quarter of an hour. It is the
   slowest single stage of the 2M story, and the one with the clearest room (batch size, `COPY`,
   fewer statements per message).
4. **The broker**: never above 5,500 messages, never near `x-max-length` (20,000), DLQ empty. The
   high-water mark held, which is the point of the valve.
5. **Lease expiry under a deep backlog.** The 6,000-row run at 57/s published 6,971 messages for
   6,000 jobs: at that rate the 5,000-message high-water mark is 87 seconds of work, longer than the
   60-second lease, so some jobs were republished while still queued. Harmless - the claim skips a
   duplicate - but wasteful. **Fixed since:** the mark is now derived from the measured rate and the
   lease (`docs/scaling.md` §4.2), so the backlog stays a fraction of a lease at any rate.

Two costs outside the measured path are worth recording because they are real at 2M:

- **Deleting a 200,000-row campaign took over 13 minutes** on this host. The cause was not the
  recipient scan: the FK from `notification_jobs` to `recipients` cascades, and Postgres runs
  `DELETE FROM notification_jobs WHERE "recipientId" = …` for every deleted recipient — on a column
  that had no index, so every lookup scanned the whole job table. The delete was quadratic in the
  campaign's size. **Fixed since:** `notification_jobs(recipientId)` is indexed (a 500-recipient
  campaign at 10k rows went from 209 ms to 16.9 ms, with the plan changing from a sequential scan to
  an index scan) and `recipients` is indexed `(campaignId, tenantId)` so ingest and the cascade share
  one index.
- **The ingest rate is the same order as the delete rate**, so a retention job must be scheduled
  against delivery, not run during one.

## 5. What this changes in the design

- `docs/scaling.md` §2 now quotes the measured ingest rate and the 15-minute 2M upload; the earlier
  100-second figure was a claim, not a measurement.
- The capacity plan keeps one worker per account band, now with the prefetch arithmetic behind it:
  `workers ≈ quota ÷ (prefetch ÷ latency)`.
- The queue high-water mark is now derived from the measured rate and the lease (the lease-expiry
  finding above), and the retention index for `recipients.campaignId` is its own card.

## 6. How the numbers were produced

- Ingest drives the real `CreateCampaign` use case: streamed CSV, validation, the rule pipeline, the
  500-row batched writes, the outbox and the credit reservation.
- Delivery seeds recipients and jobs with multi-row `INSERT ... SELECT unnest(...)`, starts the real
  feeder, worker, broker topology, Redis token bucket and rule engine, and answers the provider from
  a local stub with a fixed latency. The stub is deliberate: measuring the platform's delivery
  capacity must not also measure the simulated provider's ledger writes.
- Recipient ids and addresses are unique per run, so the dedup rule cannot (correctly) discard the
  second run's messages and make a healthy run look like a failure.
- The provider latency and prefetch are printed with every result; the quota is printed as raised
  and why.
- Run it through `npm run benchmark`, never `tsx` directly: the script hands tsx the API's tsconfig,
  because Nest's parameter decorators need it and tsx applies one tsconfig to every module it loads.
- The delivery run drains **whatever else is due** in that database, because a shared queue does not
  know which campaign is being measured: a leftover `PENDING` job from an earlier ingest run is
  published too, which shows up as `published` exceeding the run's own row count. Run it against a
  clean workspace database when the numbers need to be attributable to one campaign.
- Raw samples (delivered, published and backlog every 500 ms) are written to `.scratchpad/` for each
  run and are not committed; the table above is the summary they produce.
- A run leaves its campaign behind by default: deleting 200k rows costs more than the run itself
  (§4), and a benchmark should not spend its time on cleanup. Pass `--cleanup true` to remove it, and
  run the benchmark against a workspace database - `npm run db:test` truncates, so it is not a
  database to keep data in either.
