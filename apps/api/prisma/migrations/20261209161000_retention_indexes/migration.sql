-- Retention support. Two facts from the benchmark's 200k-row campaign delete:
--
-- 1. The FK from notification_jobs to recipients cascades, and Postgres runs
--    `DELETE FROM notification_jobs WHERE "recipientId" = ...` for every deleted recipient. That
--    column had no index, so every one of those lookups was a sequential scan of the whole job
--    table: the delete was quadratic in the size of the campaign.
-- 2. Recipients were indexed (tenantId, campaignId), but ingest and the campaign cascade both look
--    them up by campaign alone. The column order is reversed so the leading column serves both.
CREATE INDEX "notification_jobs_recipientId_idx" ON "notification_jobs" ("recipientId");

DROP INDEX "recipients_tenantId_campaignId_idx";
CREATE INDEX "recipients_campaignId_tenantId_idx" ON "recipients" ("campaignId", "tenantId");
