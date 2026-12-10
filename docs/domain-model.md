# Domain model

How the API is organised: two bounded contexts, a shared kernel, one event vocabulary and a
transactional outbox. This document is the map; the code is the proof — every rule below has a test next
to it.

## Contexts

| Context | Code | Owns |
|---|---|---|
| **Campaign Management** | `apps/api/src/campaigns` | the `Campaign` aggregate, recipients, ingest, the campaign lifecycle, retry requests |
| **Notification Delivery** | `apps/api/src/delivery` | the `Notification` aggregate, its status machine, retry policy and backoff |
| **Shared kernel** | `apps/api/src/shared` | `TenantId`, `EmailAddress`, `PhoneNumber`, `CorrelationId`, `DomainValidationError`, the event envelope |

Rules:

- A context has `domain/`, `application/`, `infrastructure/` and (for campaigns) `api/`. Domain files
  import neither Nest nor Prisma.
- `campaigns → shared` and `delivery → shared`. The contexts talk in domain events; the one
  deliberate exception is the campaign context reading the delivery context's rate-limit configuration.
- `packages/shared` is different: it is the vocabulary the web app and the API agree on (channels,
  status labels, transition tables) and ships to the browser, so it holds no domain behaviour that
  needs Node.

## Aggregates

**Campaign** (`campaigns/domain/campaign.ts`)

| Member | Meaning |
|---|---|
| `create` | validates the metadata, starts `SCHEDULED`, raises `CampaignCreated` |
| `idempotencyKeyFor(recipientId)` | `sha256(tenant:campaign:recipient:channel:template)` — the key the unique constraint enforces |
| `recordAccepted`, `recordDelivery` | counter arithmetic; the campaign row is the read model, never an aggregate over jobs |
| `finishIngest` | raises `CampaignIngestCompleted` once every recipient and job is stored |
| `requestRetry(requeued)` | resumes `FAILED → RUNNING` when something was requeued, raises `CampaignRetriesRequested`; nothing to requeue is not a change |
| `pullEvents` | drains raised events so a repository can store each exactly once |

**Notification** (`delivery/domain/notification.ts`) — the delivery-side aggregate, one message to one
recipient.

| Member | Meaning |
|---|---|
| `queue` | starts `PENDING`, raises `NotificationQueued` |
| `claim` | `PENDING → PROCESSING`; a second claim throws |
| `markSent` | `PROCESSING → SENT`, raises `NotificationSent` |
| `markFailed(reason)` | `PROCESSING → FAILED`, counts the attempt, raises `NotificationFailed` with the reason and whether it will retry |
| `planRetry(now)` | `FAILED → PENDING` with `scheduledAt = now + backoff(retryCount)`, refused once the budget is spent |
| `defer(until)` / `skip` / `discard` | the rule engine's `DELAYED` / `SKIPPED` / `DISCARDED` outcomes, each with its own event |

Transitions are checked against `canTransitionNotification` in `packages/shared`, so the worker, the
manual re-enqueue and the rule engine agree. Retry backoff is `30 s × 2^(attempt−1)`, capped at 30
minutes, five attempts — deterministic, so tests assert exact times.

## Value objects

`TenantId`, `EmailAddress`, `PhoneNumber`, `CorrelationId` (kernel); `CampaignName`, `RecipientRow`
(campaign context). Each is constructed through `create`, throws `DomainValidationError` with a field
and a reason, and is passed as the type — no layer re-validates. `EmailAddress` and `PhoneNumber` carry
`masked()` so FR-27's "mask PII in logs" is impossible to forget.

## Events

Every event carries one envelope: `eventId`, `type`, `occurredAt`, `tenantId`, `aggregateId`, `payload`.
`eventId` lets a consumer deduplicate a redelivery; `occurredAt` is when the aggregate changed, not when
the event was published.

| Type | Raised by | Meaning |
|---|---|---|
| `CampaignCreated` | Campaign | a campaign exists with its metadata |
| `CampaignIngestCompleted` | Campaign | every recipient and job is stored; counts are final |
| `CampaignRetriesRequested` | Campaign | a tenant asked for failed deliveries to be retried |
| `NotificationQueued` | Notification | a job became due |
| `NotificationSent` | Notification | the provider accepted the message |
| `NotificationFailed` | Notification | an attempt failed, with its reason |
| `NotificationSkipped` | Notification | the rule engine suppressed it (unsubscribed) |
| `NotificationDiscarded` | Notification | the rule engine refused it (duplicate) |

## Transactional outbox

`outbox_events` is written **inside the transaction of the state change it describes**:

```
BEGIN
  INSERT campaigns …            -- or UPDATE counters, or UPDATE failed jobs
  INSERT outbox_events …        -- the event raised by the aggregate
COMMIT
```

If the transaction rolls back, the event goes with it — the failure mode the outbox exists to remove
("committed but not published", "published but not committed"). Indexes: `(status, occurredAt)` for the
relay's backlog and `(tenantId, occurredAt)` for tenant-scoped replay.

The relay (`apps/api/src/outbox/outbox-relay.ts`) drains what is PENDING in `occurredAt` order and
publishes it to the `notify.events` topic exchange with publisher confirms. A row is marked PUBLISHED
only after the confirm, so a broker outage raises `attempts` and leaves the event PENDING rather than
losing it. The audit queue (`notify.events.audit`, bound to `#`) is the proof the events arrive, and
where a real consumer binds later; duplicates are possible if two relays run, which is why every event
carries an `eventId` a consumer can deduplicate on.

## What the delivery layer takes from this model

- The `Notification` aggregate and its transitions, tested, with `planRetry` producing the schedule a
  worker persists.
- `NotificationQueued` as the event the feeder raises when a job becomes due.
- The outbox table, its writer (`campaigns/infrastructure/outbox-writer.ts`) and the index the relay
  reads.
- A transition table that already allows `FAILED → PENDING`, so a manual retry and a planned retry are
  the same legal move.
