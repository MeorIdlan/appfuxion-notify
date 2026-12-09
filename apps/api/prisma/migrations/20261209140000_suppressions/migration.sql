-- FR-25: the tenant's opt-out list. An address here is checked before a job is enqueued, and
-- its job is written SKIPPED so the feeder never leases it. Keyed by the address the channel
-- sends to (lower-cased email, normalized phone, push recipient id): an opt-out follows the
-- person, not the tenant's campaign row.
CREATE TABLE "suppressions" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "channel" "Channel" NOT NULL,
    "address" TEXT NOT NULL,
    "reason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "suppressions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "suppressions_tenantId_channel_address_key" ON "suppressions"("tenantId", "channel", "address");

-- AddForeignKey
ALTER TABLE "suppressions" ADD CONSTRAINT "suppressions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
