import { NextRequest, NextResponse } from "next/server";
import { db } from "@/server/db";
import { verifyWhatsAppSignature } from "@/lib/whatsapp/client";
import { normalizePkPhone } from "@/lib/whatsapp/phone";

export const dynamic = "force-dynamic";

/**
 * GET /api/webhooks/whatsapp — Meta webhook verification handshake.
 * Configure the same WHATSAPP_WEBHOOK_VERIFY_TOKEN value in Meta App settings.
 */
export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const mode = params.get("hub.mode");
  const token = params.get("hub.verify_token");
  const challenge = params.get("hub.challenge");
  const expected = process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN;

  if (mode === "subscribe" && expected && token === expected && challenge) {
    return new NextResponse(challenge, { status: 200 });
  }
  return NextResponse.json({ error: "Verification failed" }, { status: 403 });
}

interface WhatsAppWebhookPayload {
  entry?: {
    changes?: {
      value?: {
        statuses?: { id?: string; status?: string }[];
        messages?: {
          from?: string;
          type?: string;
          text?: { body?: string };
        }[];
      };
    }[];
  }[];
}

/**
 * POST /api/webhooks/whatsapp
 * - Verifies X-Hub-Signature-256 against WHATSAPP_APP_SECRET (required in
 *   production; without it the endpoint refuses events rather than trusting
 *   unsigned payloads).
 * - Delivery/read statuses update NotificationLog by waMessageId.
 * - Inbound CONFIRM/CANCEL replies are recorded as a note on the customer's
 *   latest COD order awaiting verification, for admin approval — an inbound
 *   message never auto-cancels or auto-confirms an order by itself.
 */
export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const appSecret = process.env.WHATSAPP_APP_SECRET;

  if (process.env.NODE_ENV === "production" && !appSecret) {
    console.error("[WhatsApp Webhook] WHATSAPP_APP_SECRET not configured");
    return NextResponse.json({ error: "Webhook not configured" }, { status: 503 });
  }
  if (
    appSecret &&
    !verifyWhatsAppSignature(rawBody, req.headers.get("x-hub-signature-256"), appSecret)
  ) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  let payload: WhatsAppWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as WhatsAppWebhookPayload;
  } catch {
    return NextResponse.json({ error: "Malformed JSON payload" }, { status: 400 });
  }

  try {
    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const value = change.value ?? {};

        for (const status of value.statuses ?? []) {
          if (!status.id || !status.status) continue;
          const mapped =
            status.status === "delivered"
              ? "DELIVERED"
              : status.status === "read"
                ? "READ"
                : status.status === "failed"
                  ? "FAILED"
                  : null;
          if (!mapped) continue;
          await db.notificationLog.updateMany({
            where: { waMessageId: status.id },
            data: { status: mapped },
          });
        }

        for (const message of value.messages ?? []) {
          const text = message.text?.body?.trim().toUpperCase();
          if (text !== "CONFIRM" && text !== "CANCEL") continue;
          const phone = normalizePkPhone(message.from);
          if (!phone) continue;
          const local = `0${phone.slice(2)}`;
          const order = await db.order.findFirst({
            where: {
              paymentMethod: "COD",
              status: "PENDING_VERIFICATION",
              OR: [
                { guestPhone: { contains: local.slice(1) } },
                { shippingAddress: { phone: { contains: local.slice(1) } } },
              ],
            },
            orderBy: { createdAt: "desc" },
            select: { id: true, notes: true },
          });
          if (!order) continue;
          const note = `[WhatsApp] Customer replied ${text} — awaiting admin approval.`;
          await db.order.update({
            where: { id: order.id },
            data: { notes: order.notes ? `${order.notes}\n${note}` : note },
          });
        }
      }
    }
  } catch (error) {
    console.error("[WhatsApp Webhook Error]:", error);
    return NextResponse.json({ error: "Internal processing error" }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
