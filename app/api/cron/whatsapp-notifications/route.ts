import { NextRequest, NextResponse } from "next/server";
import { db } from "@/server/db";
import { verifyCronAuth } from "@/lib/cron-auth";
import { processNotificationQueue } from "@/lib/whatsapp/notify";

export const dynamic = "force-dynamic";

/**
 * GET /api/cron/whatsapp-notifications
 * Drains the WhatsApp notification outbox (QUEUED rows with backoff).
 * Schedule every few minutes from the tenant cron; CRON_SECRET protected.
 * No-ops cleanly while WhatsApp credentials are not configured.
 */
export async function GET(req: NextRequest) {
  const auth = verifyCronAuth(req);
  if (!auth.authorized) return auth.response!;

  try {
    const result = await processNotificationQueue(db);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    console.error("[Cron WhatsApp Notifications Error]:", error);
    return NextResponse.json(
      { error: "Failed to process notification queue" },
      { status: 500 }
    );
  }
}
