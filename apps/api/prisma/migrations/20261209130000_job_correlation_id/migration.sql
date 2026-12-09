-- FR-18: the correlation id of the request that created a campaign travels with every job it
-- produced, so one id joins the upload, the queue, the worker and the provider logs.
ALTER TABLE "notification_jobs" ADD COLUMN "correlationId" TEXT;
