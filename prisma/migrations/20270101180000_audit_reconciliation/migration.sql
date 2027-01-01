-- Audit log + notification log viewer + internal reconciliation.
-- Written idempotently (IF NOT EXISTS), matching the store-gaps migration:
-- notification_settings/notification_logs/orders.whatsappOptIn are identical
-- to the Phase 1 WhatsApp lane (PR #8), so applying both migrations in any
-- order is safe and no table is created twice.

DO $$ BEGIN
    CREATE TYPE "AuditActorType" AS ENUM ('USER', 'SYSTEM', 'WEBHOOK');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    CREATE TYPE "NotificationStatus" AS ENUM ('QUEUED', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SKIPPED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    CREATE TYPE "ReconKind" AS ENUM ('GATEWAY', 'COD_COURIER', 'STORE_CREDIT', 'INTERNAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    CREATE TYPE "ReconRunStatus" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    CREATE TYPE "ReconSeverity" AS ENUM ('INFO', 'WARNING', 'CRITICAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    CREATE TYPE "ReconItemStatus" AS ENUM ('OPEN', 'RESOLVED', 'IGNORED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "orders" ADD COLUMN IF NOT EXISTS "whatsappOptIn" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS "audit_logs" (
    "id" TEXT NOT NULL,
    "actorType" "AuditActorType" NOT NULL DEFAULT 'USER',
    "actorId" TEXT,
    "actorRole" TEXT,
    "source" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "reason" TEXT,
    "requestId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "audit_logs_entityType_entityId_createdAt_idx" ON "audit_logs"("entityType", "entityId", "createdAt");
CREATE INDEX IF NOT EXISTS "audit_logs_actorId_createdAt_idx" ON "audit_logs"("actorId", "createdAt");
CREATE INDEX IF NOT EXISTS "audit_logs_action_createdAt_idx" ON "audit_logs"("action", "createdAt");

CREATE TABLE IF NOT EXISTS "notification_settings" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "eventToggles" JSONB NOT NULL DEFAULT '{}',
    "staffNumbers" JSONB NOT NULL DEFAULT '[]',
    "publicNumber" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notification_settings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "notification_logs" (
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
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "notification_logs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "notification_logs_idempotencyKey_key" ON "notification_logs"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "notification_logs_status_nextAttemptAt_idx" ON "notification_logs"("status", "nextAttemptAt");
CREATE INDEX IF NOT EXISTS "notification_logs_orderId_idx" ON "notification_logs"("orderId");
CREATE INDEX IF NOT EXISTS "notification_logs_waMessageId_idx" ON "notification_logs"("waMessageId");

CREATE TABLE IF NOT EXISTS "reconciliation_runs" (
    "id" TEXT NOT NULL,
    "kind" "ReconKind" NOT NULL DEFAULT 'INTERNAL',
    "source" TEXT NOT NULL DEFAULT 'internal',
    "periodFrom" TIMESTAMP(3) NOT NULL,
    "periodTo" TIMESTAMP(3) NOT NULL,
    "status" "ReconRunStatus" NOT NULL DEFAULT 'RUNNING',
    "totals" JSONB NOT NULL DEFAULT '{}',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "reconciliation_runs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "reconciliation_runs_kind_createdAt_idx" ON "reconciliation_runs"("kind", "createdAt");

CREATE TABLE IF NOT EXISTS "reconciliation_items" (
    "id" TEXT NOT NULL,
    "runId" TEXT,
    "checkType" TEXT NOT NULL,
    "severity" "ReconSeverity" NOT NULL DEFAULT 'WARNING',
    "orderId" TEXT,
    "transactionId" TEXT,
    "entityType" TEXT,
    "entityId" TEXT,
    "expectedMinor" INTEGER,
    "actualMinor" INTEGER,
    "currency" TEXT NOT NULL DEFAULT 'PKR',
    "detail" JSONB,
    "status" "ReconItemStatus" NOT NULL DEFAULT 'OPEN',
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionNote" TEXT,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "reconciliation_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "reconciliation_items_dedupeKey_key" ON "reconciliation_items"("dedupeKey");
CREATE INDEX IF NOT EXISTS "reconciliation_items_status_severity_createdAt_idx" ON "reconciliation_items"("status", "severity", "createdAt");
CREATE INDEX IF NOT EXISTS "reconciliation_items_orderId_idx" ON "reconciliation_items"("orderId");
CREATE INDEX IF NOT EXISTS "reconciliation_items_checkType_status_idx" ON "reconciliation_items"("checkType", "status");

DO $$ BEGIN
    ALTER TABLE "notification_logs" ADD CONSTRAINT "notification_logs_orderId_fkey"
        FOREIGN KEY ("orderId") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "reconciliation_items" ADD CONSTRAINT "reconciliation_items_runId_fkey"
        FOREIGN KEY ("runId") REFERENCES "reconciliation_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
