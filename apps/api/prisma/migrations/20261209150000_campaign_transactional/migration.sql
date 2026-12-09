-- FR-26: a transactional campaign (password reset, receipt) may ignore quiet hours. The flag
-- is campaign-level because "is this message urgent" is a property of the send, not the person.
ALTER TABLE "campaigns" ADD COLUMN "transactional" BOOLEAN NOT NULL DEFAULT false;
