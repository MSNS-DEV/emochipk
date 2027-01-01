import type { PrismaClient } from "@prisma/client";
import { isWhatsAppConfigured, sendWhatsAppTemplate } from "./client";
import { normalizePkPhone } from "./phone";
import {
  templateNameForEvent,
  templateParamsForEvent,
  type NotificationEvent,
  type OrderNotificationContext,
} from "./templates";

/**
 * Notification outbox (Phase 1).
 *
 * Order flows call enqueue* only — a row is written (or skipped) and the
 * cron processor sends it. Nothing here throws into checkout/order paths:
 * callers wrap in try/catch and a WhatsApp outage can never fail an order.
 * Idempotency: one row per order+event+recipient (unique key), so retries
 * and duplicate status updates never double-message a customer.
 */

export interface StaffNumber {
  name: string;
  phone: string;
  role?: string;
  active: boolean;
}

export async function getNotificationSettings(db: PrismaClient) {
  return db.notificationSettings.upsert({
    where: { id: "singleton" },
    create: { id: "singleton" },
    update: {},
  });
}

function eventEnabled(toggles: unknown, event: NotificationEvent): boolean {
  if (!toggles || typeof toggles !== "object") return true;
  const value = (toggles as Record<string, unknown>)[event];
  return value !== false;
}

async function enqueueOne(
  db: PrismaClient,
  params: {
    orderId?: string | null;
    event: NotificationEvent;
    recipientRaw: string | null | undefined;
    ctx: OrderNotificationContext;
    enabled: boolean;
  }
): Promise<void> {
  const recipient = normalizePkPhone(params.recipientRaw);
  if (!recipient) return;
  const idempotencyKey = `${params.orderId ?? "none"}:${params.event}:${recipient}`;
  const ready = params.enabled && isWhatsAppConfigured();
  await db.notificationLog.upsert({
    where: { idempotencyKey },
    create: {
      orderId: params.orderId ?? null,
      event: params.event,
      recipient,
      templateName: templateNameForEvent(params.event),
      bodyParams: templateParamsForEvent(params.event, params.ctx),
      status: ready ? "QUEUED" : "SKIPPED",
      error: ready ? null : "WhatsApp disabled or not configured",
      idempotencyKey,
    },
    update: {}, // already enqueued/sent: never duplicate
  });
}

export interface EnqueueOrderParams {
  orderId: string;
  customerPhone?: string | null;
  whatsappOptIn?: boolean;
  ctx: OrderNotificationContext;
}

/** Customer notification for one event (respects opt-in + settings). */
export async function enqueueCustomerNotification(
  db: PrismaClient,
  event: NotificationEvent,
  params: EnqueueOrderParams
): Promise<void> {
  if (params.whatsappOptIn === false) return;
  const settings = await getNotificationSettings(db);
  await enqueueOne(db, {
    orderId: params.orderId,
    event,
    recipientRaw: params.customerPhone,
    ctx: params.ctx,
    enabled: settings.enabled && eventEnabled(settings.eventToggles, event),
  });
}

/** Staff alert (admin/salesmen numbers from settings) for a new order. */
export async function enqueueStaffNewOrderAlert(
  db: PrismaClient,
  params: EnqueueOrderParams
): Promise<void> {
  const settings = await getNotificationSettings(db);
  const staff = (Array.isArray(settings.staffNumbers)
    ? (settings.staffNumbers as unknown as StaffNumber[])
    : []
  ).filter((s) => s?.active && s.phone);
  for (const member of staff) {
    await enqueueOne(db, {
      orderId: params.orderId,
      event: "admin_new_order",
      recipientRaw: member.phone,
      ctx: params.ctx,
      enabled:
        settings.enabled &&
        eventEnabled(settings.eventToggles, "admin_new_order"),
    });
  }
}

const MAX_ATTEMPTS = 5;

/** Drain due QUEUED rows. Called by the cron route; safe to run repeatedly. */
export async function processNotificationQueue(
  db: PrismaClient,
  limit = 50
): Promise<{ sent: number; failed: number; skipped: number }> {
  const result = { sent: 0, failed: 0, skipped: 0 };
  if (!isWhatsAppConfigured()) return result;

  const due = await db.notificationLog.findMany({
    where: {
      status: "QUEUED",
      OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: new Date() } }],
    },
    orderBy: { createdAt: "asc" },
    take: limit,
  });

  for (const row of due) {
    const send = await sendWhatsAppTemplate({
      to: row.recipient,
      templateName: row.templateName,
      languageCode: row.languageCode,
      bodyParams: Array.isArray(row.bodyParams)
        ? (row.bodyParams as string[])
        : [],
    });
    if (send.ok) {
      await db.notificationLog.update({
        where: { id: row.id },
        data: {
          status: "SENT",
          waMessageId: send.waMessageId ?? null,
          attempts: { increment: 1 },
          error: null,
        },
      });
      result.sent += 1;
    } else {
      const attempts = row.attempts + 1;
      const exhausted = attempts >= MAX_ATTEMPTS;
      await db.notificationLog.update({
        where: { id: row.id },
        data: {
          status: exhausted ? "FAILED" : "QUEUED",
          attempts,
          error: send.error ?? "Send failed",
          // exponential backoff: 2, 4, 8, 16 minutes
          nextAttemptAt: exhausted
            ? null
            : new Date(Date.now() + 2 ** attempts * 60_000),
        },
      });
      result.failed += 1;
    }
  }
  return result;
}
