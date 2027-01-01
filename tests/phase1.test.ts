import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "crypto";

import { normalizePkPhone } from "../lib/whatsapp/phone";
import {
  eventForOrderStatus,
  templateNameForEvent,
  templateParamsForEvent,
} from "../lib/whatsapp/templates";
import { verifyWhatsAppSignature } from "../lib/whatsapp/client";
import {
  enabledPaymentMethods,
  gatewayAmountMatches,
  isPaymentMethodEnabled,
  normalizeGatewayAmountPKR,
} from "../lib/payment/methods";

// ── WhatsApp phone normalization ──────────────────────────────────────────
test("normalizePkPhone accepts common PK formats", () => {
  assert.equal(normalizePkPhone("0300-1234567"), "923001234567");
  assert.equal(normalizePkPhone("+92 300 1234567"), "923001234567");
  assert.equal(normalizePkPhone("923001234567"), "923001234567");
  assert.equal(normalizePkPhone("3001234567"), "923001234567");
  assert.equal(normalizePkPhone("00923001234567"), "923001234567");
});

test("normalizePkPhone rejects invalid numbers", () => {
  assert.equal(normalizePkPhone(""), null);
  assert.equal(normalizePkPhone(null), null);
  assert.equal(normalizePkPhone("12345"), null);
  assert.equal(normalizePkPhone("+1 555 123 4567"), null);
  assert.equal(normalizePkPhone("021-34567890"), null); // landline, not mobile
});

// ── Payment-method gating ─────────────────────────────────────────────────
test("only COD and CARD are enabled by default", () => {
  assert.deepEqual(enabledPaymentMethods({}), ["COD", "CARD"]);
  assert.equal(isPaymentMethodEnabled("JAZZCASH", {}), false);
  assert.equal(isPaymentMethodEnabled("EASYPAISA", {}), false);
  assert.equal(isPaymentMethodEnabled("RAAST", {}), false);
  assert.equal(isPaymentMethodEnabled("STORE_CREDIT", {}), false);
  assert.equal(isPaymentMethodEnabled("COD", {}), true);
});

test("PAYMENTS_ENABLED_METHODS can enable a proven gateway, COD always stays", () => {
  const env = { PAYMENTS_ENABLED_METHODS: "card, jazzcash" };
  assert.equal(isPaymentMethodEnabled("JAZZCASH", env), true);
  assert.equal(isPaymentMethodEnabled("COD", env), true);
  assert.equal(isPaymentMethodEnabled("RAAST", env), false);
  assert.deepEqual(enabledPaymentMethods({ PAYMENTS_ENABLED_METHODS: "bogus" }), ["COD"]);
});

// ── Safepay amount verification ───────────────────────────────────────────
test("gateway amount normalization handles paisa and PKR", () => {
  assert.equal(normalizeGatewayAmountPKR(500000, 5000), 5000); // paisa
  assert.equal(normalizeGatewayAmountPKR(5000, 5000), 5000); // PKR
  assert.equal(normalizeGatewayAmountPKR("500000", 5000), 5000);
  assert.equal(normalizeGatewayAmountPKR(undefined, 5000), null);
  assert.equal(normalizeGatewayAmountPKR(0, 5000), null);
});

test("gatewayAmountMatches rejects mismatches, tolerates missing amount", () => {
  assert.equal(gatewayAmountMatches(500000, 5000), true);
  assert.equal(gatewayAmountMatches(100, 5000), false);
  assert.equal(gatewayAmountMatches(999900, 5000), false);
  assert.equal(gatewayAmountMatches(undefined, 5000), true);
});

// ── WhatsApp templates ────────────────────────────────────────────────────
test("template names default and env-override", () => {
  assert.equal(templateNameForEvent("order_shipped", {}), "order_shipped");
  assert.equal(
    templateNameForEvent("order_shipped", {
      WHATSAPP_TEMPLATE_ORDER_SHIPPED: "em_order_shipped_v2",
    }),
    "em_order_shipped_v2"
  );
});

test("template params are positional and complete", () => {
  assert.deepEqual(
    templateParamsForEvent("order_confirmed", {
      orderNumber: "EM-ABC",
      customerName: "Ali",
      totalAmountPKR: 4999,
    }),
    ["Ali", "EM-ABC", "PKR 4,999"]
  );
  assert.deepEqual(
    templateParamsForEvent("order_shipped", {
      orderNumber: "EM-ABC",
      customerName: "Ali",
      courierService: "POSTEX",
      awbNumber: "AWB123",
    }),
    ["Ali", "EM-ABC", "POSTEX", "AWB123"]
  );
  assert.deepEqual(
    templateParamsForEvent("admin_new_order", {
      orderNumber: "EM-ABC",
      totalAmountPKR: 2500,
      paymentMethod: "COD",
      city: "Sialkot",
    }),
    ["EM-ABC", "PKR 2,500", "COD", "Sialkot"]
  );
});

test("order status maps to notification events", () => {
  assert.equal(eventForOrderStatus("SHIPPED"), "order_shipped");
  assert.equal(eventForOrderStatus("OUT_FOR_DELIVERY"), "out_for_delivery");
  assert.equal(eventForOrderStatus("DELIVERED"), "delivered");
  assert.equal(eventForOrderStatus("RETURNED"), "return_update");
  assert.equal(eventForOrderStatus("PENDING"), null);
  assert.equal(eventForOrderStatus("PACKED"), null);
});

// ── WhatsApp webhook signature ────────────────────────────────────────────
test("verifyWhatsAppSignature accepts valid and rejects tampered payloads", () => {
  const secret = "test-app-secret";
  const body = JSON.stringify({ entry: [] });
  const signature =
    "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex");
  assert.equal(verifyWhatsAppSignature(body, signature, secret), true);
  assert.equal(verifyWhatsAppSignature(body + " ", signature, secret), false);
  assert.equal(verifyWhatsAppSignature(body, signature, "wrong"), false);
  assert.equal(verifyWhatsAppSignature(body, null, secret), false);
  assert.equal(verifyWhatsAppSignature(body, signature, null), false);
});
