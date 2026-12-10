-- The delivery gate for a not-yet-accepted campaign. `finish()` stamps this once every row is
-- validated and the credits are reserved; the feeder only leases jobs whose campaign carries it.
-- A nullable timestamp is cheaper and clearer than a status value: it doubles as the audit time
-- of when the upload was accepted, and it needs no transition handling.
ALTER TABLE "campaigns" ADD COLUMN "ingestedAt" TIMESTAMPTZ(3);
