/**
 * Safepay webhook transition policy (pure, no DB / no secrets).
 *
 * The route handler verifies the HMAC signature over the raw body
 * first, then asks this module what to do. Keeping the decision pure
 * makes the critical cases unit-testable without a database or live
 * credentials: duplicate delivery, out-of-order events, amount /
 * currency mismatch, and events landing on orders they must not touch.
 *
 * Rules (docs/payments/webhooks.md):
 * - A terminal PAID order is never downgraded by a later FAILED event.
 * - A duplicate FAILED event is a no-op — in particular it must not
 *   restore inventory a second time.
 * - PAID with a mismatched amount or currency is HELD for review,
 *   never marked paid and never fulfilled.
 * - PAID arriving for a cancelled order, or any gateway event for a
 *   COD order, is held for review instead of applied.
 * - Unknown states are ignored (acknowledged, no state change).
 * - If the gateway payload carries no amount, the transition applies
 *   but amountVerified=false so the caller can log the weaker check.
 *   Confirm the real Safepay sandbox payload shape and tighten this
 *   to a hard requirement once amount is known to always be present.
 */

export type WebhookAction = "apply_paid" | "apply_failed" | "duplicate" | "hold" | "ignore";

export interface WebhookDecision {
  action: WebhookAction;
  reason: string;
  amountVerified: boolean;
}

export interface WebhookTransitionInput {
  /** Gateway state, upper-cased by caller: 'PAID' | 'FAILED' | other. */
  state: string;
  orderStatus: string;
  paymentStatus: string;
  orderPaymentMethod: string;
  /** Server-computed order total in PKR. */
  orderTotalPkr: number;
  /** Amount from the webhook payload, if present (PKR or paisa). */
  eventAmount?: number | null;
  /** Currency from the webhook payload, if present. */
  eventCurrency?: string | null;
}

/**
 * True/false when an amount was supplied, null when it was not.
 * Safepay session initiation sends paisa (amount * 100); accept either
 * the PKR total or the paisa total so a unit convention difference
 * does not hold legitimate payments, while any other value mismatches.
 */
export function amountMatchesOrder(
  eventAmount: number | null | undefined,
  orderTotalPkr: number
): boolean | null {
  if (eventAmount === null || eventAmount === undefined) return null;
  if (!Number.isFinite(eventAmount)) return false;
  const inPkr = Math.abs(eventAmount - orderTotalPkr) <= 0.01;
  const inPaisa = Math.abs(eventAmount - Math.round(orderTotalPkr * 100)) <= 1;
  return inPkr || inPaisa;
}

export function decideWebhookTransition(input: WebhookTransitionInput): WebhookDecision {
  const state = input.state.toUpperCase();
  const amountCheck = amountMatchesOrder(input.eventAmount, input.orderTotalPkr);
  const amountVerified = amountCheck === true;

  if (state !== "PAID" && state !== "FAILED") {
    return { action: "ignore", reason: `unknown_state:${state}`, amountVerified };
  }

  // Terminal paid: duplicate PAID and out-of-order FAILED are both no-ops.
  if (input.paymentStatus === "PAID_DIGITAL") {
    return {
      action: "duplicate",
      reason: state === "PAID" ? "already_paid" : "failed_after_paid",
      amountVerified,
    };
  }

  // Gateway events must never move a COD order.
  if (input.orderPaymentMethod === "COD") {
    return { action: "hold", reason: "gateway_event_for_cod_order", amountVerified };
  }

  if (state === "FAILED") {
    // Already cancelled (e.g. by an earlier FAILED delivery): no-op so
    // inventory is not restored twice.
    if (input.orderStatus === "CANCELLED") {
      return { action: "duplicate", reason: "already_cancelled", amountVerified };
    }
    return { action: "apply_failed", reason: "gateway_failed", amountVerified };
  }

  // state === "PAID"
  if (input.eventCurrency && input.eventCurrency.toUpperCase() !== "PKR") {
    return { action: "hold", reason: "currency_mismatch", amountVerified: false };
  }
  if (amountCheck === false) {
    return { action: "hold", reason: "amount_mismatch", amountVerified: false };
  }
  if (input.orderStatus === "CANCELLED") {
    return { action: "hold", reason: "paid_after_cancelled", amountVerified };
  }
  return { action: "apply_paid", reason: "gateway_paid", amountVerified };
}
