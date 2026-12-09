-- The feeder's lease: a job handed to the broker is not handed out again until the lease
-- expires, which bounds duplicate publishes without ever losing work on a crash.
ALTER TABLE "notification_jobs" ADD COLUMN "enqueuedAt" TIMESTAMPTZ(3);

-- The feeder's access path: due work in one channel, ordered by schedule. The existing
-- (status, scheduledAt) index serves it; this one keeps the lease filter cheap.
CREATE INDEX "notification_jobs_status_scheduledAt_enqueuedAt_idx"
  ON "notification_jobs" ("status", "scheduledAt", "enqueuedAt");
