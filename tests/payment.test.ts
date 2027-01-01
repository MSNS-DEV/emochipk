import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  COD_FEE_PKR,
  computeOrderTotal,
  enabledCheckoutMethods,
  initialOrderPaymentState,
  isPaymentMethodEnabled,
} from "../lib/payment/methods";
import {
  amountMatchesOrder,
  decideWebhookTransition,
  type WebhookTransitionInput,
} from "../lib/payment/webhook-policy";
import { SafepayService } from "../lib/payment/safepay";

// ---------------------------------------------------------------------------
// Method gating (spec G1/G2): unbacked methods hidden + rejected by default
// ---------------------------------------------------------------------------

test("gating: only COD and CARD enabled by default", () => {
  assert.deepEqual(enabledCheckoutMethods({}), ["COD", "CARD"]);
  for (const m of ["JAZZCASH", "EASYPAISA", "RAAST", "STORE_CREDIT", "LOYALTY_POINTS"]) {
    assert.equal(isPaymentMethodEnabled(m, {}), false, m);
  }
  assert.equal(isPaymentMethodEnabled("COD", {}), true);
  assert.equal(isPaymentMethodEnabled("CARD", {}), true);
  assert.equal(isPaymentMethodEnabled("BITCOIN", {}), false);
});

test("gating: flag exactly 'true' enables one method; rollback flips it off", () => {
  const on = { NEXT_PUBLIC_PAYMENT_ENABLE_JAZZCASH: "true" };
  assert.equal(isPaymentMethodEnabled("JAZZCASH", on), true);
  assert.deepEqual(enabledCheckoutMethods(on), ["COD", "JAZZCASH", "CARD"]);
  for (const v of ["false", "1", "yes", "TRUE", ""]) {
    assert.equal(
      isPaymentMethodEnabled("JAZZCASH", { NEXT_PUBLIC_PAYMENT_ENABLE_JAZZCASH: v }),
      false,
      v
    );
  }
  assert.equal(isPaymentMethodEnabled("JAZZCASH", {}), false); // rolled back
});

// ---------------------------------------------------------------------------
// COD regression (spec P4/G4) + order-total integrity (G6)
// ---------------------------------------------------------------------------

test("COD: initial state is verification + pending collection, fee PKR 50", () => {
  assert.deepEqual(initialOrderPaymentState("COD"), {
    status: "PENDING_VERIFICATION",
    paymentStatus: "COD_PENDING_COLLECTION",
  });
  assert.equal(COD_FEE_PKR, 50);
});

test("prepaid: initial state is pending + unpaid, no COD fee", () => {
  assert.deepEqual(initialOrderPaymentState("CARD"), {
    status: "PENDING",
    paymentStatus: "UNPAID",
  });
  assert.equal(
    computeOrderTotal({ subtotal: 4000, discountAmount: 0, shippingCost: 250, paymentMethod: "CARD" }),
    4250
  );
});

test("order total: COD fee included, discount/shipping applied, floored at 0", () => {
  assert.equal(
    computeOrderTotal({ subtotal: 4000, discountAmount: 500, shippingCost: 250, paymentMethod: "COD" }),
    3800 // 4000 - 500 + 250 + 50
  );
  assert.equal(
    computeOrderTotal({ subtotal: 6000, discountAmount: 0, shippingCost: 0, paymentMethod: "COD" }),
    6050
  );
  assert.equal(
    computeOrderTotal({ subtotal: 100, discountAmount: 500, shippingCost: 0, paymentMethod: "CARD" }),
    0
  );
});

// ---------------------------------------------------------------------------
// Webhook signature (spec W4/W5): HMAC over raw body, constant-time compare
// ---------------------------------------------------------------------------

const SECRET = "test-only-webhook-secret";
function sign(body: string, secret = SECRET): string {
  return crypto.createHmac("sha256", secret).update(body).digest("hex");
}

test("signature: valid HMAC accepted, tampered body / wrong secret rejected", () => {
  process.env.SAFEPAY_WEBHOOK_SECRET = SECRET;
  const body = JSON.stringify({ data: { state: "PAID", order_id: "EM-TEST" } });
  assert.equal(SafepayService.verifyWebhookSignature(body, sign(body)), true);
  assert.equal(SafepayService.verifyWebhookSignature(body + " ", sign(body)), false);
  assert.equal(SafepayService.verifyWebhookSignature(body, sign(body, "other")), false);
  assert.equal(SafepayService.verifyWebhookSignature(body, ""), false);
  assert.equal(SafepayService.verifyWebhookSignature(body, "not-hex"), false);
  assert.equal(SafepayService.verifyWebhookSignature(body, sign(body).slice(0, 32)), false);
});

test("signature: missing webhook secret fails closed", () => {
  const body = "{}";
  const sig = sign(body);
  delete process.env.SAFEPAY_WEBHOOK_SECRET;
  // Module-level fallback was captured at import (empty in test env).
  assert.equal(SafepayService.verifyWebhookSignature(body, sig), false);
  process.env.SAFEPAY_WEBHOOK_SECRET = SECRET;
});

// ---------------------------------------------------------------------------
// Webhook idempotency / ordering / amount policy (spec W1, W5-W9)
// ---------------------------------------------------------------------------

const base: WebhookTransitionInput = {
  state: "PAID",
  orderStatus: "PENDING",
  paymentStatus: "UNPAID",
  orderPaymentMethod: "CARD",
  orderTotalPkr: 4250,
  eventAmount: 4250,
  eventCurrency: "PKR",
};

test("webhook: PAID with matching amount/currency applies, verified", () => {
  assert.deepEqual(decideWebhookTransition(base), {
    action: "apply_paid",
    reason: "gateway_paid",
    amountVerified: true,
  });
});

test("webhook W1: duplicate PAID delivery is a no-op", () => {
  const d = decideWebhookTransition({ ...base, orderStatus: "PROCESSING", paymentStatus: "PAID_DIGITAL" });
  assert.equal(d.action, "duplicate");
  assert.equal(d.reason, "already_paid");
});

test("webhook W8: FAILED after PAID never downgrades a paid order", () => {
  const d = decideWebhookTransition({
    ...base, state: "FAILED", orderStatus: "PROCESSING", paymentStatus: "PAID_DIGITAL",
  });
  assert.equal(d.action, "duplicate");
  assert.equal(d.reason, "failed_after_paid");
});

test("webhook: FAILED applies once; duplicate FAILED is a no-op (no double inventory restore)", () => {
  assert.equal(decideWebhookTransition({ ...base, state: "FAILED" }).action, "apply_failed");
  const dup = decideWebhookTransition({ ...base, state: "FAILED", orderStatus: "CANCELLED" });
  assert.equal(dup.action, "duplicate");
  assert.equal(dup.reason, "already_cancelled");
});

test("webhook W6: amount mismatch is held, never paid", () => {
  for (const eventAmount of [1, 4249, 4251, 4250000]) {
    const d = decideWebhookTransition({ ...base, eventAmount });
    assert.equal(d.action, "hold", String(eventAmount));
    assert.equal(d.reason, "amount_mismatch");
    assert.equal(d.amountVerified, false);
  }
});

test("webhook: paisa-denominated amount matches the PKR total", () => {
  assert.equal(amountMatchesOrder(425000, 4250), true);
  assert.equal(amountMatchesOrder(4250, 4250), true);
  assert.equal(amountMatchesOrder(undefined, 4250), null);
  assert.equal(amountMatchesOrder(Number.NaN, 4250), false);
  const d = decideWebhookTransition({ ...base, eventAmount: 425000 });
  assert.equal(d.action, "apply_paid");
  assert.equal(d.amountVerified, true);
});

test("webhook: currency mismatch held; missing amount applies unverified (logged)", () => {
  const cur = decideWebhookTransition({ ...base, eventCurrency: "USD" });
  assert.equal(cur.action, "hold");
  assert.equal(cur.reason, "currency_mismatch");
  const noAmount = decideWebhookTransition({ ...base, eventAmount: undefined, eventCurrency: undefined });
  assert.equal(noAmount.action, "apply_paid");
  assert.equal(noAmount.amountVerified, false);
});

test("webhook W9: PAID for a cancelled order is held for review", () => {
  const d = decideWebhookTransition({ ...base, orderStatus: "CANCELLED" });
  assert.equal(d.action, "hold");
  assert.equal(d.reason, "paid_after_cancelled");
});

test("webhook: gateway event for a COD order is held, COD flow untouched", () => {
  const d = decideWebhookTransition({
    ...base, orderPaymentMethod: "COD",
    orderStatus: "PENDING_VERIFICATION", paymentStatus: "COD_PENDING_COLLECTION",
  });
  assert.equal(d.action, "hold");
  assert.equal(d.reason, "gateway_event_for_cod_order");
});

test("webhook: unknown state ignored without state change", () => {
  const d = decideWebhookTransition({ ...base, state: "PENDING_3DS" });
  assert.equal(d.action, "ignore");
});
