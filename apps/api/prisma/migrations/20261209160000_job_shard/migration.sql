-- The feed partition (FR-32). Every job carries the shard of its campaign, so a feeder process can
-- lease its own slice of the table instead of contending with every other feeder over one global
-- due-time order, and so a two-million-recipient campaign occupies one shard rather than all of them.
--
-- The expression is the SQL twin of `shardFor` in `src/shared/domain/shard.ts`: the first seven hex
-- characters of md5(campaign id), which is always inside a signed 32-bit integer, modulo 16. A
-- database check asserts the two agree, because two implementations of one hash is a bug waiting.
ALTER TABLE "notification_jobs" ADD COLUMN "shard" SMALLINT;

UPDATE "notification_jobs"
SET "shard" = (('x' || substr(md5(lower("campaignId"::text)), 1, 7))::bit(28)::int % 16)::smallint;

ALTER TABLE "notification_jobs" ALTER COLUMN "shard" SET NOT NULL;

-- The lease's access path is now (shard, status, scheduledAt): equality on the partition, the status
-- set, a range on due time. The two global indexes it replaces only served the unpartitioned lease,
-- and every extra index is write amplification on the table that takes the most writes.
DROP INDEX "notification_jobs_status_scheduledAt_idx";
DROP INDEX "notification_jobs_status_scheduledAt_enqueuedAt_idx";

CREATE INDEX "notification_jobs_shard_status_scheduledAt_idx"
  ON "notification_jobs" ("shard", "status", "scheduledAt");
