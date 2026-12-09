# Diagrams

`system-architecture.svg` is the Part 5 architecture figure (FR-34). `system-architecture.png` is the
same figure exported for the Word document, and `system-architecture.html` is the OpenDesign artifact
it was produced from.

`scaling-benchmark.html` is the Part 4 results figure: what the benchmark measured, in three panels
(ingest rate, delivery throughput against concurrency, and the headroom over one provider account).
`scaling-benchmark.png` is its 1600 x 762 export and is the one embedded in
[`../scaling-benchmark.md`](../scaling-benchmark.md). Both figures are drawn in the dashboard's design
tokens, so the documents and the product read as one system.

The written explanation that goes with it is [`../system-design.md`](../system-design.md); the
decisions behind every element are in
[`../superpowers/specs/2026-12-08-system-design.md`](../superpowers/specs/2026-12-08-system-design.md).

## Where the figure comes from

It is drawn in **OpenDesign**, in this project, from the brief in the design record. The `.html` file
is the artifact OpenDesign renders; the `.svg` is the same drawing with the page's CSS inlined as
presentation attributes, so it stands alone in Word, on GitHub and in any image viewer; the `.png` is
a 1760 × 1080 export of that SVG. Keep the three in step: change the figure in OpenDesign (or edit the
SVG, which is plain `<rect>`, `<text>` and `<path>`), then re-export the PNG and the `.svg` from the
artifact.

## What it shows

Four bands, left to right, are the path a campaign takes, and each is also a trust and scaling
boundary. The column on the right is observability and control; the strip at the bottom is the
concerns that apply to every band.

| Band                    | Contains                                                                                                                                         | Boundary it enforces                                                                    |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| 1 · Clients             | Operations dashboard: create a campaign, list and detail, sign-in                                                                                | Browser validation only; the dashboard holds no delivery state                          |
| 2 · Edge + API          | API gateway, campaign service (upload + CSV stream, rule engine, query API, outbox relay + job feeder)                                           | The API never calls a provider; it writes rows and an outbox event in one transaction   |
| 3 · Data + queue        | PostgreSQL primary, read replica, transactional outbox, RabbitMQ (channel queues, retry lane, DLQ), Redis (token buckets, dedup), object storage | A job is a row; the queue carries job ids, so a lost message cannot lose a notification |
| 4 · Delivery            | Delivery workers (claim + idempotency, circuit breaker, retry with backoff), provider adapters, three simulated providers                        | Workers own the provider conversation and write status back to the row                  |
| Observability + control | Traces, metrics, logs, dashboards and alerts, dead-letter queue                                                                                  | Every notification is one traceable chain; failures are inspectable and replayable      |
| Cross-cutting           | Tenant isolation, idempotency, back-pressure, retention, secrets and supply chain                                                                | Applies to every component, not one box                                                 |

## Reading the arrows

- **Solid blue, numbered 1–7**: the normal path, in order. Dashboard → gateway → campaign service →
  PostgreSQL (batched inserts plus the outbox row) → outbox relay → RabbitMQ → worker → adapter →
  provider, and back to the row with status, attempt and counters.
- **Red dashed**: a failure path. The inset in band 4 is the provider-error path (5xx or 429 → the
  circuit opens for 30 s → the job is requeued as `DELAYED`); the line on the right is a job that
  exhausted its five attempts reaching the dead-letter queue.
- **Numbered badges** sit on the arrow they label, so the numbers read as a sequence rather than a
  legend to look up.

## The broker and the cache are different boxes

- **RabbitMQ** carries work: `delivery.email`, `delivery.sms` and `delivery.push` as quorum queues,
  a retry lane built from delay queues (a TTL plus a dead-letter exchange sends the message back to
  its channel), a dead-letter queue for what exhausted its attempts, and publisher confirms so the
  outbox relay knows a message is safe before it marks the event published. The queue is **fed in
  waves**: the feeder publishes due jobs at the rate the provider quota allows, so the queue holds
  minutes of work rather than a campaign's worth of messages.
- **Redis** holds what must be shared and cheap: the per-tenant and per-provider token buckets
  (atomic Lua check-and-decrement) and the dedup keys with their TTL. It is not the queue — a queue is
  a place where a message must survive, and that is RabbitMQ's job, not a cache's.

## Numbers on the figure

The scale callout at the top is the arithmetic that shapes the design: 10M notifications a day is
~116/s average and ~1,200/s at a ten-times burst, and one provider account allows 100 requests a
minute per channel. That last number, not API throughput, is the ceiling — so the design scales
provider accounts and workers, and says so instead of pretending differently.

## The benchmark figure

Three panels, one claim each: ingest runs at 2.2-2.4 k rows/s, so a 2M upload is about fifteen
minutes; delivery runs from 58 to 256 messages a second, bounded by prefetch divided by per-message
latency; and one worker is 34x a single provider account, so the quota — not the platform — is the
ceiling. The ingest bars encode **duration on a shared 0-100 second scale** (42.0 s and 92.8 s)
rather than row count, because the point they make is that doubling the file doubles the time. The
footer carries the state the benchmark ended in: every seeded job `SENT`, dead-letter queue empty.

## Editing

- Fonts are a system stack (system-ui, Inter, Segoe UI); the palette is the dashboard's design tokens,
  so the figure and the product look like one system.
- The SVG has no stylesheet, no embedded raster image and no external reference: every colour, size
  and weight is an attribute on the element, which is what lets Word and GitHub render it as designed.
- Keep the bands to the same vertical grid when adding a node, and re-check the drawing at 1760 px and
  at 1200 px before committing. A node that does not fit the grid is a sign the band is doing too much.

To re-export, open `system-architecture.svg` at its natural size (1760 × 1080) and export at that size;
the committed PNG is that export.
