import { test } from "node:test";
import assert from "node:assert/strict";
import { diffFields, maskEmail, maskPhone, redactValue, writeAudit } from "../lib/audit";
import {
  agingBucket,
  canIgnore,
  evaluateInternalReconciliation,
  summarizeCodOutstanding,
  toMinor,
  type ReconOrder,
  type ReconTransaction,
} from "../lib/reconciliation";

const NOW = new Date("2027-01-15T00:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000);

function order(over: Partial<ReconOrder>): ReconOrder {
  return {
    id: "o1",
    orderNumber: "EM-1",
    status: "DELIVERED",
    paymentMethod: "CARD",
    paymentStatus: "PAID_DIGITAL",
    totalAmount: 1000,
    courierService: "POSTEX",
    awbNumber: "AWB1",
    createdAt: daysAgo(20),
    updatedAt: daysAgo(2),
    ...over,
  };
}
function tx(over: Partial<ReconTransaction>): ReconTransaction {
  return {
    id: "t1",
    orderId: "o1",
    gateway: "SAFEPAY",
    status: "CAPTURED",
    amount: 1000,
    currency: "PKR",
    createdAt: daysAgo(19),
    ...over,
  };
}
const types = (findings: ReturnType<typeof evaluateInternalReconciliation>) =>
  findings.map((f) => f.checkType).sort();

test("redaction: secrets dropped, phone/email masked, nested + long strings", () => {
  const out = redactValue({
    password: "hunter2",
    apiKey: "sk-live",
    phone: "923001234567",
    email: "customer@example.com",
    nested: { tokenHash: "abc", note: "ok" },
  }) as Record<string, unknown>;
  assert.equal(out.password, "[redacted]");
  assert.equal(out.apiKey, "[redacted]");
  assert.equal(out.phone, maskPhone("923001234567"));
  assert.ok(!String(out.phone).includes("300123"));
  assert.equal(out.email, maskEmail("customer@example.com"));
  assert.deepEqual(out.nested, { tokenHash: "[redacted]", note: "ok" });
});

test("diffFields: changed fields only, redacted", () => {
  const diff = diffFields(
    { status: "PACKED", phone: "923001234567", role: "CUSTOMER" },
    { status: "SHIPPED", phone: "923009999999", role: "CUSTOMER" },
    ["status", "phone", "role"]
  );
  assert.deepEqual(Object.keys(diff.before).sort(), ["phone", "status"]);
  assert.equal(diff.after.status, "SHIPPED");
  assert.ok(!String(diff.after.phone).includes("300999"));
});

test("writeAudit redacts before insert and defaults actor type", async () => {
  let saved: Record<string, unknown> | null = null;
  await writeAudit(
    { auditLog: { create: async ({ data }) => { saved = data; } } },
    {
      actorId: "u1",
      actorRole: "ADMIN",
      action: "user.update",
      entityType: "User",
      entityId: "u2",
      before: { role: "CUSTOMER", password: "x" },
      after: { role: "ADMIN" },
    }
  );
  assert.equal(saved!.actorType, "USER");
  assert.deepEqual(saved!.before, { role: "CUSTOMER", password: "[redacted]" });
});

test("toMinor / aging buckets", () => {
  assert.equal(toMinor("1234.56"), 123456);
  assert.equal(toMinor(50), 5000);
  assert.equal(agingBucket(7), "0-7");
  assert.equal(agingBucket(8), "8-14");
  assert.equal(agingBucket(30), "15-30");
  assert.equal(agingBucket(31), "30+");
  assert.equal(canIgnore("CRITICAL"), false);
  assert.equal(canIgnore("WARNING"), true);
});

test("clean paid order produces no findings; re-run is deterministic (dedupe keys)", () => {
  assert.deepEqual(evaluateInternalReconciliation([order({})], [tx({})], [], { now: NOW }), []);
  const bad = [order({ paymentStatus: "UNPAID", createdAt: daysAgo(3), status: "PENDING" })];
  const a = evaluateInternalReconciliation(bad, [tx({})], [], { now: NOW });
  const b = evaluateInternalReconciliation(bad, [tx({})], [], { now: NOW });
  assert.deepEqual(a.map((f) => f.dedupeKey), b.map((f) => f.dedupeKey));
  assert.ok(types(a).includes("captured_not_marked_paid"));
});

test("paid without transaction, amount mismatch, duplicate capture", () => {
  assert.deepEqual(
    types(evaluateInternalReconciliation([order({})], [], [], { now: NOW })),
    ["paid_without_transaction"]
  );
  assert.deepEqual(
    types(evaluateInternalReconciliation([order({})], [tx({ amount: 900 })], [], { now: NOW })),
    ["amount_mismatch"]
  );
  const dup = evaluateInternalReconciliation(
    [order({})],
    [tx({}), tx({ id: "t2" })],
    [],
    { now: NOW }
  );
  assert.ok(types(dup).includes("duplicate_paid"));
  assert.equal(dup.find((f) => f.checkType === "duplicate_paid")!.severity, "CRITICAL");
});

test("refund exceeds paid + orphan transaction", () => {
  const findings = evaluateInternalReconciliation(
    [order({ paymentStatus: "REFUNDED" })],
    [tx({}), tx({ id: "t2", status: "REFUNDED", amount: 1500 }), tx({ id: "t3", orderId: "ghost" })],
    [],
    { now: NOW }
  );
  assert.ok(types(findings).includes("refund_exceeds_paid"));
  assert.ok(types(findings).includes("transaction_without_order"));
});

test("stuck prepaid only for non-COD unpaid non-terminal older than 24h", () => {
  const stuck = order({ status: "PENDING", paymentStatus: "UNPAID", createdAt: daysAgo(2) });
  assert.ok(types(evaluateInternalReconciliation([stuck], [], [], { now: NOW })).includes("stuck_prepaid"));
  const cod = order({ paymentMethod: "COD", paymentStatus: "COD_PENDING_COLLECTION", status: "PENDING_VERIFICATION", createdAt: daysAgo(2) });
  assert.deepEqual(evaluateInternalReconciliation([cod], [], [], { now: NOW }), []);
  const fresh = order({ status: "PENDING", paymentStatus: "UNPAID", createdAt: daysAgo(0) });
  assert.deepEqual(evaluateInternalReconciliation([fresh], [], [], { now: NOW }), []);
});

test("COD unremitted after window, settled-not-delivered is critical", () => {
  const old = order({
    paymentMethod: "COD",
    paymentStatus: "COD_PENDING_COLLECTION",
    status: "DELIVERED",
    updatedAt: daysAgo(40),
  });
  const findings = evaluateInternalReconciliation([old], [], [], { now: NOW });
  assert.deepEqual(types(findings), ["cod_unremitted"]);
  assert.equal(findings[0].severity, "CRITICAL"); // >30 days
  const recent = { ...old, updatedAt: daysAgo(3) };
  assert.deepEqual(evaluateInternalReconciliation([recent], [], [], { now: NOW }), []);
  const rto = order({ paymentMethod: "COD", paymentStatus: "COD_SETTLED_BY_COURIER", status: "RTO" });
  assert.deepEqual(types(evaluateInternalReconciliation([rto], [], [], { now: NOW })), [
    "cod_settled_not_delivered",
  ]);
});

test("store credit inconsistencies", () => {
  const findings = evaluateInternalReconciliation([], [], [
    { id: "c1", voucherCode: "V1", amount: 500, remaining: 600, status: "ACTIVE", expiresAt: daysAgo(-10) },
    { id: "c2", voucherCode: "V2", amount: 500, remaining: 100, status: "ACTIVE", expiresAt: daysAgo(1) },
    { id: "c3", voucherCode: "V3", amount: 500, remaining: 0, status: "REDEEMED", expiresAt: daysAgo(-10) },
  ], { now: NOW });
  assert.deepEqual(findings.map((f) => f.entityId).sort(), ["c1", "c2"]);
});

test("COD outstanding summary by courier and bucket", () => {
  const orders = [
    order({ id: "a", paymentMethod: "COD", paymentStatus: "COD_PENDING_COLLECTION", totalAmount: 1000, updatedAt: daysAgo(3), courierService: "POSTEX" }),
    order({ id: "b", paymentMethod: "COD", paymentStatus: "COD_PENDING_COLLECTION", totalAmount: 2000, updatedAt: daysAgo(20), courierService: "LEOPARDS" }),
    order({ id: "c", paymentMethod: "COD", paymentStatus: "COD_SETTLED_BY_COURIER", totalAmount: 5000 }),
  ];
  const summary = summarizeCodOutstanding(orders, NOW);
  assert.equal(summary.totalMinor, 300000);
  assert.equal(summary.count, 2);
  assert.equal(summary.byCourier.POSTEX.totalMinor, 100000);
  assert.equal(summary.byBucket["15-30"].count, 1);
});
