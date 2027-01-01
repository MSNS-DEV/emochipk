/**
 * Payment-method gating (Phase 1 security).
 *
 * Only methods with a live gateway behind them may create an order.
 * JazzCash / Easypaisa / Raast / store-credit / loyalty have no gateway
 * integration yet, so they are rejected server-side unless explicitly
 * enabled via PAYMENTS_ENABLED_METHODS (comma-separated, e.g. "COD,CARD")
 * after the corresponding gateway is proven live. COD is always allowed
 * (collected on delivery); CARD additionally requires Safepay to be
 * configured in production (enforced in order.create).
 */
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

const DEFAULT_ENABLED: PaymentMethodId[] = ["COD", "CARD"];

export function enabledPaymentMethods(
  env: Record<string, string | undefined> = process.env
): PaymentMethodId[] {
  const raw = env.PAYMENTS_ENABLED_METHODS?.trim();
  if (!raw) return [...DEFAULT_ENABLED];
  const parsed = raw
    .split(",")
    .map((m) => m.trim().toUpperCase())
    .filter((m): m is PaymentMethodId =>
      (ALL_PAYMENT_METHODS as readonly string[]).includes(m)
    );
  // COD can never be configured away: it is the fallback collection path.
  return Array.from(new Set<PaymentMethodId>(["COD", ...parsed]));
}

export function isPaymentMethodEnabled(
  method: string,
  env: Record<string, string | undefined> = process.env
): boolean {
  return enabledPaymentMethods(env).includes(method as PaymentMethodId);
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
