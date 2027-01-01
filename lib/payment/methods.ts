/**
 * Payment-method gating + order-total rules (pure, no DB / no secrets).
 *
 * Only COD and CARD (Safepay hosted checkout) are backed by a real
 * collection flow today. JazzCash / Easypaisa / Raast / store credit /
 * loyalty points must stay disabled at checkout and rejected by the API
 * until a gateway actually collects for them — otherwise orders are
 * created UNPAID with no way to collect (see docs/payments/overview.md
 * and docs/phase1-security-whatsapp-safepay.md).
 *
 * Two enablement mechanisms are honoured (union of the payment-testing
 * and Phase 1 branches):
 *
 * 1. `PAYMENTS_ENABLED_METHODS` — comma-separated server allowlist
 *    (e.g. "COD,CARD"). When set to a non-empty value it is
 *    authoritative: a method not listed stays disabled even if its
 *    per-method flag is on (fail-closed), and CARD can be configured
 *    away. COD is always allowed; it is the fallback collection path.
 * 2. Per-method flags — when no allowlist is set, COD and CARD are
 *    enabled by default and a wallet/credit method is enabled only
 *    when its flag is exactly "true"
 *    (`NEXT_PUBLIC_PAYMENT_ENABLE_JAZZCASH` / `_EASYPAISA` / `_RAAST`,
 *    `PAYMENT_ENABLE_STORE_CREDIT` / `_LOYALTY_POINTS`). Rollback is
 *    flipping the flag off; in-flight gateway orders still resolve via
 *    webhook.
 *
 * The wallet flags are NEXT_PUBLIC_* so the checkout UI and the server
 * read the same values. NOTE: in client components pass an explicit env
 * object with statically-referenced process.env.NEXT_PUBLIC_* values —
 * dynamic process.env[name] lookups are not inlined into the browser
 * bundle by Next.js. The allowlist is server-only, so enabling a
 * wallet end-to-end means setting its NEXT_PUBLIC flag for the UI and,
 * if PAYMENTS_ENABLED_METHODS is set, listing the method there too.
 */

export const COD_FEE_PKR = 50;

export const ALL_PAYMENT_METHODS = [
  "COD",
  "RAAST",
  "JAZZCASH",
  "EASYPAISA",
  "CARD",
  "STORE_CREDIT",
  "LOYALTY_POINTS",
] as const;

export type PaymentMethodId = (typeof ALL_PAYMENT_METHODS)[number];

export type CheckoutPaymentMethod = "COD" | "CARD" | "JAZZCASH" | "EASYPAISA" | "RAAST";
export type OrderPaymentMethod = CheckoutPaymentMethod | "STORE_CREDIT" | "LOYALTY_POINTS";

export const CHECKOUT_PAYMENT_METHODS: CheckoutPaymentMethod[] = [
  "COD",
  "JAZZCASH",
  "EASYPAISA",
  "RAAST",
  "CARD",
];

export type PaymentEnv = Record<string, string | undefined>;

const DEFAULT_ENABLED: PaymentMethodId[] = ["COD", "CARD"];

/** Per-method enable flags (honoured when no allowlist is set). */
const ENABLE_FLAG: Partial<Record<PaymentMethodId, string>> = {
  JAZZCASH: "NEXT_PUBLIC_PAYMENT_ENABLE_JAZZCASH",
  EASYPAISA: "NEXT_PUBLIC_PAYMENT_ENABLE_EASYPAISA",
  RAAST: "NEXT_PUBLIC_PAYMENT_ENABLE_RAAST",
  STORE_CREDIT: "PAYMENT_ENABLE_STORE_CREDIT",
  LOYALTY_POINTS: "PAYMENT_ENABLE_LOYALTY_POINTS",
};

function isKnownMethod(method: string): method is PaymentMethodId {
  return (ALL_PAYMENT_METHODS as readonly string[]).includes(method);
}

/**
 * Parsed PAYMENTS_ENABLED_METHODS allowlist, or null when unset/empty.
 * Unknown entries are dropped; COD is always included.
 */
function allowlistFromEnv(env: PaymentEnv): PaymentMethodId[] | null {
  const raw = env.PAYMENTS_ENABLED_METHODS?.trim();
  if (!raw) return null;
  const parsed = raw
    .split(",")
    .map((m) => m.trim().toUpperCase())
    .filter(isKnownMethod);
  // COD can never be configured away: it is the fallback collection path.
  return Array.from(new Set<PaymentMethodId>(["COD", ...parsed]));
}

export function enabledPaymentMethods(
  env: PaymentEnv = process.env
): PaymentMethodId[] {
  const allowlist = allowlistFromEnv(env);
  if (allowlist) return allowlist;
  const flagEnabled = ALL_PAYMENT_METHODS.filter((m) => {
    const flag = ENABLE_FLAG[m];
    return flag !== undefined && env[flag] === "true";
  });
  return Array.from(new Set<PaymentMethodId>([...DEFAULT_ENABLED, ...flagEnabled]));
}

export function isPaymentMethodEnabled(
  method: string,
  env: PaymentEnv = process.env
): boolean {
  if (!isKnownMethod(method)) return false; // unknown method: never enabled
  return enabledPaymentMethods(env).includes(method);
}

export function enabledCheckoutMethods(
  env: PaymentEnv = process.env
): CheckoutPaymentMethod[] {
  return CHECKOUT_PAYMENT_METHODS.filter((m) => isPaymentMethodEnabled(m, env));
}

/** Initial order/payment status for a freshly created order. */
export function initialOrderPaymentState(method: string): {
  status: "PENDING_VERIFICATION" | "PENDING";
  paymentStatus: "COD_PENDING_COLLECTION" | "UNPAID";
} {
  return method === "COD"
    ? { status: "PENDING_VERIFICATION", paymentStatus: "COD_PENDING_COLLECTION" }
    : { status: "PENDING", paymentStatus: "UNPAID" };
}

/**
 * Server-side order total. The client-sent total is never trusted; this
 * recomputes from server prices. COD adds the PKR 50 fee the checkout
 * UI displays (previously the UI showed it but the stored total omitted
 * it). Prepaid methods never pay the COD fee.
 */
export function computeOrderTotal(input: {
  subtotal: number;
  discountAmount: number;
  shippingCost: number;
  paymentMethod: string;
}): number {
  const codFee = input.paymentMethod === "COD" ? COD_FEE_PKR : 0;
  return Math.max(
    0,
    input.subtotal - input.discountAmount + input.shippingCost + codFee
  );
}

/**
 * Normalize a gateway-reported amount to PKR for comparison with the order
 * total. Safepay reports amounts in paisa (minor units); some payloads use
 * major units. A value at least 10x the expected total is treated as paisa.
 * Returns null when the payload carries no usable amount.
 */
export function normalizeGatewayAmountPKR(
  raw: unknown,
  expectedTotalPKR: number
): number | null {
  const value = typeof raw === "string" ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  if (expectedTotalPKR > 0 && value >= expectedTotalPKR * 10) {
    return value / 100;
  }
  return value;
}

/** True when a gateway amount matches the order total (1 PKR tolerance). */
export function gatewayAmountMatches(
  raw: unknown,
  expectedTotalPKR: number
): boolean {
  const normalized = normalizeGatewayAmountPKR(raw, expectedTotalPKR);
  if (normalized === null) return true; // no amount in payload: nothing to check
  return Math.abs(normalized - expectedTotalPKR) <= 1;
}
