/**
 * Internal reconciliation checks (read-and-flag; never auto-mutates orders).
 *
 * Pure functions over plain rows so they are unit-testable without a DB.
 * Money is compared in integer minor units (PKR paisa). External inputs
 * (gateway settlement / courier remittance CSV) are a later phase; these
 * checks use only Order + PaymentTransaction + StoreCredit already in the DB.
 */

export type ReconSeverity = "INFO" | "WARNING" | "CRITICAL";

export interface ReconFinding {
  checkType: string;
  severity: ReconSeverity;
  orderId: string | null;
  transactionId: string | null;
  entityType: string;
  entityId: string;
  expectedMinor: number | null;
  actualMinor: number | null;
  detail: Record<string, unknown>;
  dedupeKey: string;
}

type Money = number | string | { toString(): string };

export interface ReconOrder {
  id: string;
  orderNumber: string;
  status: string;
  paymentMethod: string;
  paymentStatus: string;
  totalAmount: Money;
  courierService?: string | null;
  awbNumber?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface ReconTransaction {
  id: string;
  orderId: string;
  gateway: string;
  status: string; // INITIATED | PENDING_3DS | CAPTURED | FAILED | CANCELLED | REFUNDED
  amount: Money;
  currency?: string;
  createdAt: Date | string;
}

export interface ReconStoreCredit {
  id: string;
  voucherCode: string;
  amount: Money;
  remaining: Money;
  status: string; // ACTIVE | REDEEMED | EXPIRED
  expiresAt: Date | string;
}

export interface ReconOptions {
  now?: Date;
  /** Prepaid UNPAID orders older than this are stuck. Default 24h. */
  stuckPrepaidHours?: number;
  /** Delivered COD still unremitted after this many days is flagged. Default 14. */
  codRemittanceWindowDays?: number;
}

export function toMinor(value: Money): number {
  return Math.round(Number(String(value)) * 100);
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function ageDays(from: Date | string, now: Date): number {
  return Math.floor((now.getTime() - new Date(from).getTime()) / DAY_MS);
}

export type AgingBucket = "0-7" | "8-14" | "15-30" | "30+";

export function agingBucket(days: number): AgingBucket {
  if (days <= 7) return "0-7";
  if (days <= 14) return "8-14";
  if (days <= 30) return "15-30";
  return "30+";
}

const TERMINAL_UNPAID_OK = new Set(["CANCELLED", "CANCELLED_VERIFICATION_FAILED", "RTO", "RETURNED"]);
const NON_GATEWAY_METHODS = new Set(["COD", "STORE_CREDIT", "LOYALTY_POINTS"]);

export function evaluateInternalReconciliation(
  orders: ReconOrder[],
  transactions: ReconTransaction[],
  storeCredits: ReconStoreCredit[] = [],
  options: ReconOptions = {}
): ReconFinding[] {
  const now = options.now ?? new Date();
  const stuckMs = (options.stuckPrepaidHours ?? 24) * 60 * 60 * 1000;
  const codWindowDays = options.codRemittanceWindowDays ?? 14;
  const findings: ReconFinding[] = [];

  const txByOrder = new Map<string, ReconTransaction[]>();
  for (const tx of transactions) {
    const list = txByOrder.get(tx.orderId) ?? [];
    list.push(tx);
    txByOrder.set(tx.orderId, list);
  }
  const orderById = new Map(orders.map((o) => [o.id, o]));

  const push = (f: Omit<ReconFinding, "dedupeKey"> & { dedupeKey?: string }) => {
    findings.push({
      ...f,
      dedupeKey: f.dedupeKey ?? `${f.checkType}:${f.entityType}:${f.entityId}`,
    });
  };

  // Captured/refunded transactions whose order is missing from the input set.
  for (const tx of transactions) {
    if (!orderById.has(tx.orderId) && (tx.status === "CAPTURED" || tx.status === "REFUNDED")) {
      push({
        checkType: "transaction_without_order",
        severity: "CRITICAL",
        orderId: null,
        transactionId: tx.id,
        entityType: "PaymentTransaction",
        entityId: tx.id,
        expectedMinor: null,
        actualMinor: toMinor(tx.amount),
        detail: { gateway: tx.gateway, status: tx.status, orphanOrderId: tx.orderId },
      });
    }
  }

  for (const order of orders) {
    const txs = txByOrder.get(order.id) ?? [];
    const captured = txs.filter((t) => t.status === "CAPTURED");
    const refunded = txs.filter((t) => t.status === "REFUNDED");
    const capturedMinor = captured.reduce((sum, t) => sum + toMinor(t.amount), 0);
    const refundedMinor = refunded.reduce((sum, t) => sum + toMinor(t.amount), 0);
    const totalMinor = toMinor(order.totalAmount);
    const base = {
      orderId: order.id,
      transactionId: null,
      entityType: "Order",
      entityId: order.id,
    };
    const detail = {
      orderNumber: order.orderNumber,
      status: order.status,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      courierService: order.courierService ?? null,
      awbNumber: order.awbNumber ?? null,
    };

    // 1. Money captured but order not marked paid.
    if (
      capturedMinor > 0 &&
      !["PAID_DIGITAL", "REFUNDED", "PARTIAL_REFUND"].includes(order.paymentStatus)
    ) {
      push({
        ...base,
        checkType: "captured_not_marked_paid",
        severity: "CRITICAL",
        expectedMinor: totalMinor,
        actualMinor: capturedMinor,
        detail: { ...detail, capturedCount: captured.length },
      });
    }

    // 2. Order marked paid digitally with no captured transaction.
    if (
      order.paymentStatus === "PAID_DIGITAL" &&
      captured.length === 0 &&
      !NON_GATEWAY_METHODS.has(order.paymentMethod)
    ) {
      push({
        ...base,
        checkType: "paid_without_transaction",
        severity: "CRITICAL",
        expectedMinor: totalMinor,
        actualMinor: 0,
        detail,
      });
    }

    // 3. Captured amount != order total (exact, minor units).
    if (
      captured.length > 0 &&
      order.paymentStatus === "PAID_DIGITAL" &&
      capturedMinor !== totalMinor
    ) {
      push({
        ...base,
        checkType: "amount_mismatch",
        severity: "WARNING",
        expectedMinor: totalMinor,
        actualMinor: capturedMinor,
        detail: { ...detail, capturedCount: captured.length },
      });
    }

    // 4. Duplicate capture: more than one CAPTURED and over-collected.
    if (captured.length > 1 && capturedMinor > totalMinor) {
      push({
        ...base,
        checkType: "duplicate_paid",
        severity: "CRITICAL",
        expectedMinor: totalMinor,
        actualMinor: capturedMinor,
        detail: { ...detail, capturedCount: captured.length },
      });
    }

    // 5. Refunds exceeding / without capture; refunded order with no refund row.
    if (refundedMinor > 0 && refundedMinor > capturedMinor) {
      push({
        ...base,
        checkType: "refund_exceeds_paid",
        severity: "CRITICAL",
        expectedMinor: capturedMinor,
        actualMinor: refundedMinor,
        detail: { ...detail, refundCount: refunded.length },
      });
    }
    if (order.paymentStatus === "REFUNDED" && refunded.length === 0 && captured.length > 0) {
      push({
        ...base,
        checkType: "refunded_without_transaction",
        severity: "WARNING",
        expectedMinor: capturedMinor,
        actualMinor: 0,
        detail,
      });
    }

    // 6. Stuck prepaid: non-COD, UNPAID, not terminal, older than threshold.
    if (
      order.paymentStatus === "UNPAID" &&
      !NON_GATEWAY_METHODS.has(order.paymentMethod) &&
      !TERMINAL_UNPAID_OK.has(order.status) &&
      now.getTime() - new Date(order.createdAt).getTime() > stuckMs
    ) {
      push({
        ...base,
        checkType: "stuck_prepaid",
        severity: "WARNING",
        expectedMinor: totalMinor,
        actualMinor: 0,
        detail: { ...detail, ageDays: ageDays(order.createdAt, now) },
      });
    }

    // 7. COD cash: delivered but courier has not settled within the window.
    if (
      order.paymentMethod === "COD" &&
      order.status === "DELIVERED" &&
      order.paymentStatus === "COD_PENDING_COLLECTION"
    ) {
      const days = ageDays(order.updatedAt, now);
      if (days > codWindowDays) {
        push({
          ...base,
          checkType: "cod_unremitted",
          severity: days > 30 ? "CRITICAL" : "WARNING",
          expectedMinor: totalMinor,
          actualMinor: 0,
          detail: { ...detail, ageDays: days, agingBucket: agingBucket(days) },
        });
      }
    }

    // 8. COD settled by courier for an order that was never delivered
    //    (cash collected on a cancelled/RTO/returned order — urgent).
    if (
      order.paymentStatus === "COD_SETTLED_BY_COURIER" &&
      ["CANCELLED", "CANCELLED_VERIFICATION_FAILED", "RTO", "RETURNED"].includes(order.status)
    ) {
      push({
        ...base,
        checkType: "cod_settled_not_delivered",
        severity: "CRITICAL",
        expectedMinor: 0,
        actualMinor: totalMinor,
        detail,
      });
    }
  }

  // 9. Store-credit ledger sanity (balance-only model; flag inconsistencies).
  for (const credit of storeCredits) {
    const amountMinor = toMinor(credit.amount);
    const remainingMinor = toMinor(credit.remaining);
    const problems: string[] = [];
    if (remainingMinor < 0) problems.push("negative_remaining");
    if (remainingMinor > amountMinor) problems.push("remaining_exceeds_amount");
    if (credit.status === "ACTIVE" && new Date(credit.expiresAt).getTime() < now.getTime())
      problems.push("active_but_expired");
    if (credit.status === "REDEEMED" && remainingMinor > 0)
      problems.push("redeemed_with_balance");
    if (problems.length > 0) {
      push({
        checkType: "store_credit_inconsistency",
        severity: "WARNING",
        orderId: null,
        transactionId: null,
        entityType: "StoreCredit",
        entityId: credit.id,
        expectedMinor: amountMinor,
        actualMinor: remainingMinor,
        detail: { voucherCode: credit.voucherCode, status: credit.status, problems },
      });
    }
  }

  return findings;
}

export interface CodOutstanding {
  totalMinor: number;
  count: number;
  byCourier: Record<string, { totalMinor: number; count: number }>;
  byBucket: Record<AgingBucket, { totalMinor: number; count: number }>;
}

/** Headline owner number: delivered COD cash not yet settled by couriers. */
export function summarizeCodOutstanding(orders: ReconOrder[], now = new Date()): CodOutstanding {
  const byBucket: CodOutstanding["byBucket"] = {
    "0-7": { totalMinor: 0, count: 0 },
    "8-14": { totalMinor: 0, count: 0 },
    "15-30": { totalMinor: 0, count: 0 },
    "30+": { totalMinor: 0, count: 0 },
  };
  const byCourier: CodOutstanding["byCourier"] = {};
  let totalMinor = 0;
  let count = 0;
  for (const order of orders) {
    if (
      order.paymentMethod !== "COD" ||
      order.status !== "DELIVERED" ||
      order.paymentStatus !== "COD_PENDING_COLLECTION"
    )
      continue;
    const minor = toMinor(order.totalAmount);
    totalMinor += minor;
    count += 1;
    const bucket = agingBucket(ageDays(order.updatedAt, now));
    byBucket[bucket].totalMinor += minor;
    byBucket[bucket].count += 1;
    const courier = order.courierService ?? "UNKNOWN";
    byCourier[courier] ??= { totalMinor: 0, count: 0 };
    byCourier[courier].totalMinor += minor;
    byCourier[courier].count += 1;
  }
  return { totalMinor, count, byCourier, byBucket };
}

/** CRITICAL findings must be resolved, never ignored. */
export function canIgnore(severity: string): boolean {
  return severity !== "CRITICAL";
}
