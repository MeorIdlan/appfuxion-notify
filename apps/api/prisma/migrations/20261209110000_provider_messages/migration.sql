-- The simulated provider's ledger: every call is recorded instead of being sent, which is
-- how the assessment asks notification output to be "logged to the database".
CREATE TYPE "ProviderMessageStatus" AS ENUM ('ACCEPTED', 'REJECTED');

CREATE TABLE "provider_messages" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "channel" "Channel" NOT NULL,
    "recipient" TEXT,
    "recipientMasked" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" "ProviderMessageStatus" NOT NULL,
    "error" TEXT,
    "latencyMs" INTEGER NOT NULL,
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_messages_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "provider_messages_tenantId_createdAt_idx"
  ON "provider_messages" ("tenantId", "createdAt");
CREATE INDEX "provider_messages_channel_createdAt_idx"
  ON "provider_messages" ("channel", "createdAt");
