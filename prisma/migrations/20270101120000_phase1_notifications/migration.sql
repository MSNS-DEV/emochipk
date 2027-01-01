-- Phase 1: WhatsApp notification outbox/settings (additive only).
-- Apply to production only with explicit approval; safe to run before the
-- WhatsApp env credentials exist (settings row defaults to disabled).

ALTER TABLE "orders" ADD COLUMN "whatsappOptIn" BOOLEAN NOT NULL DEFAULT true;

CREATE TYPE "NotificationStatus" AS ENUM ('QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SKIPPED');

CREATE TABLE "notification_settings" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "eventToggles" JSONB NOT NULL DEFAULT '{}',
    "staffNumbers" JSONB NOT NULL DEFAULT '[]',
    "publicNumber" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "notification_settings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "notification_logs" (
    "id" TEXT NOT NULL,
    "orderId" TEXT,
    "event" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'WHATSAPP',
    "recipient" TEXT NOT NULL,
    "templateName" TEXT NOT NULL,
    "languageCode" TEXT NOT NULL DEFAULT 'en',
    "bodyParams" JSONB NOT NULL DEFAULT '[]',
    "status" "NotificationStatus" NOT NULL DEFAULT 'QUEUED',
    "waMessageId" TEXT,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "notification_logs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "notification_logs_idempotencyKey_key" ON "notification_logs"("idempotencyKey");
CREATE INDEX "notification_logs_status_nextAttemptAt_idx" ON "notification_logs"("status", "nextAttemptAt");
CREATE INDEX "notification_logs_orderId_idx" ON "notification_logs"("orderId");
CREATE INDEX "notification_logs_waMessageId_idx" ON "notification_logs"("waMessageId");

ALTER TABLE "notification_logs"
    ADD CONSTRAINT "notification_logs_orderId_fkey"
    FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

INSERT INTO "notification_settings" ("id", "enabled", "eventToggles", "staffNumbers", "updatedAt")
VALUES ('singleton', false, '{}', '[]', CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
