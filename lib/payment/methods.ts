/**
 * Payment-method gating + order-total rules (pure, no DB / no secrets).
 *
 * Only COD and CARD (Safepay hosted checkout) are backed by a real
 * collection flow today. JazzCash / Easypaisa / Raast / store credit /
 * loyalty points must stay hidden at checkout and rejected by the API
 * until a gateway actually collects for them — otherwise orders are
 * created UNPAID with no way to collect (see docs/payments/overview.md).
 *
 * A method is enabled only when its flag is exactly "true". Rollback is
 * flipping the flag off; in-flight gateway orders still resolve via
 * webhook. Flags are NEXT_PUBLIC_* so the checkout UI and the server
 * read the same values. NOTE: in client components pass an explicit env
 * object with statically-referenced process.env.NEXT_PUBLIC_* values —
 * dynamic process.env[name] lookups are not inlined into the browser
 * bundle by Next.js.
 */

export const COD_FEE_PKR = 50;

export type CheckoutPaymentMethod = "COD" | "CARD" | "JAZZCASH" | "EASYPAISA" | "RAAST";
export type OrderPaymentMethod = CheckoutPaymentMethod | "STORE_CREDIT" | "LOYALTY_POINTS";

export const CHECKOUT_PAYMENT_METHODS: CheckoutPaymentMethod[] = [
  "COD",
  "JAZZCASH",
  "EASYPAISA",
  "RAAST",
  "CARD",
];

/** Methods with a live collection flow; always enabled. */
const ALWAYS_ENABLED: ReadonlySet<string> = new Set(["COD", "CARD"]);

const ENABLE_FLAG: Record<string, string> = {
  JAZZCASH: "NEXT_PUBLIC_PAYMENT_ENABLE_JAZZCASH",
  EASYPAISA: "NEXT_PUBLIC_PAYMENT_ENABLE_EASYPAISA",
  RAAST: "NEXT_PUBLIC_PAYMENT_ENABLE_RAAST",
  STORE_CREDIT: "PAYMENT_ENABLE_STORE_CREDIT",
  LOYALTY_POINTS: "PAYMENT_ENABLE_LOYALTY_POINTS",
};

export type PaymentEnv = Record<string, string | undefined>;

export function isPaymentMethodEnabled(
  method: string,
  env: PaymentEnv = process.env
): boolean {
  if (ALWAYS_ENABLED.has(method)) return true;
  const flag = ENABLE_FLAG[method];
  if (!flag) return false; // unknown method: never enabled
  return env[flag] === "true";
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
