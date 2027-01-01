import crypto from "crypto";
import { normalizePkPhone } from "./phone";

/**
 * Meta WhatsApp Cloud API client (direct, no BSP).
 *
 * Env-gated: with WHATSAPP_ACCESS_TOKEN / WHATSAPP_PHONE_NUMBER_ID unset the
 * integration is off and sends return { ok: false, skipped: true } instead
 * of throwing, so checkout and order flows never depend on WhatsApp.
 * Secrets come only from the tenant environment — never from code or DB.
 */
export function isWhatsAppConfigured(
  env: Record<string, string | undefined> = process.env
): boolean {
  return Boolean(env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID);
}

export interface SendTemplateResult {
  ok: boolean;
  skipped?: boolean;
  waMessageId?: string;
  error?: string;
}

export async function sendWhatsAppTemplate(params: {
  to: string;
  templateName: string;
  languageCode?: string;
  bodyParams?: string[];
}): Promise<SendTemplateResult> {
  if (!isWhatsAppConfigured()) {
    return { ok: false, skipped: true, error: "WhatsApp not configured" };
  }
  const to = normalizePkPhone(params.to);
  if (!to) return { ok: false, error: "Invalid recipient phone number" };

  const version = process.env.WHATSAPP_API_VERSION?.trim() || "v21.0";
  const url = `https://graph.facebook.com/${version}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.WHATSAPP_ACCESS_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        type: "template",
        template: {
          name: params.templateName,
          language: { code: params.languageCode || "en" },
          ...(params.bodyParams?.length
            ? {
                components: [
                  {
                    type: "body",
                    parameters: params.bodyParams.map((text) => ({
                      type: "text",
                      text: text || "-",
                    })),
                  },
                ],
              }
            : {}),
        },
      }),
    });

    const data = (await res.json().catch(() => ({}))) as {
      messages?: { id?: string }[];
      error?: { message?: string };
    };
    if (!res.ok) {
      return { ok: false, error: data.error?.message || `Graph API HTTP ${res.status}` };
    }
    return { ok: true, waMessageId: data.messages?.[0]?.id };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

/**
 * Verify Meta's X-Hub-Signature-256 webhook signature (HMAC-SHA256 of the
 * raw body with the app secret), constant-time. Pure and unit-tested.
 */
export function verifyWhatsAppSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  appSecret: string | null | undefined
): boolean {
  if (!signatureHeader || !appSecret) return false;
  const expected =
    "sha256=" +
    crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const a = Buffer.from(signatureHeader.trim().toLowerCase());
  const b = Buffer.from(expected.toLowerCase());
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
