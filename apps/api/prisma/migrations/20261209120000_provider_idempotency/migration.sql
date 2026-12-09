-- The provider's own idempotency guarantee (FR-15): a key that was already accepted is not
-- accepted again, so the one window the worker cannot close on its own - a crash between
-- provider acceptance and the attempt commit - costs one redelivery request, not one extra
-- message. A rejected row does not block the key: a retry has to be able to try again.
CREATE UNIQUE INDEX "provider_messages_accepted_idempotency_key"
  ON "provider_messages" ("tenantId", "idempotencyKey")
  WHERE "status" = 'ACCEPTED' AND "idempotencyKey" IS NOT NULL;
