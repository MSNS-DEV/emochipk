# Refunds and reconciliation

## Current state: not implemented

There is no refund flow, no reconciliation report, and no admin
payments audit UI in the codebase today. `PaymentStatus` has `REFUNDED`
/ `PARTIAL_REFUND` and `PaymentTransactionStatus` has `REFUNDED`, but no
code transitions an order or transaction into them. Until this is
built:

- Refund a paid order manually in the Safepay dashboard, then update
  the order status in admin and record the gateway refund reference in
  the order notes. Never edit `paymentStatus` directly in the DB
  without leaving that audit note.
- Reconcile by exporting Safepay settlements and matching
  `transactionReference` + amount against `payment_transactions`
  manually. Investigate any settlement row with no matching order, any
  `CAPTURED` transaction with no settlement, and any amount difference
  before fulfilling held orders.

## Target design (build next, sandbox first)

```
PAID_DIGITAL ──admin refund (audited: actor, amount, reason)──▶ REFUND_PENDING
REFUND_PENDING ──signed webhook──▶ REFUNDED / PARTIAL_REFUND / REFUND_FAILED
```

Rules:

1. Refund initiation is admin-only, idempotent (double-click / two
   admins = one refund), and capped at the captured amount; partial
   refunds track the remaining refundable balance.
2. Every refund is a new `PaymentTransaction` row (or a linked refund
   record) — never mutate the captured row. Terminal rows are
   append-only.
3. Order confirmation rules apply symmetrically: the refund is final
   only on the signed webhook, not on the API response alone.
4. `REFUND_FAILED` alerts an admin with a documented retry path; it
   never silently re-charges or re-refunds.
5. Daily reconciliation job compares gateway settlements with
   `payment_transactions` and surfaces matched / missing / extra /
   amount-mismatched rows in an admin payments report. Mismatches hold
   fulfilment for the affected orders until triaged
   ([runbook.md](./runbook.md)).
6. Audit-log every admin payment/refund/status change: actor, before,
   after, timestamp.

## Sandbox test cases (when built)

| # | Case | Expected |
|---|---|---|
| R1 | Full refund of sandbox paid order | `REFUND_PENDING` → `REFUNDED` on webhook; audit entry |
| R2 | Partial refund, then second partial exceeding paid total | Second rejected; remaining balance correct |
| R3 | Refund failure webhook | `REFUND_FAILED`, admin alert, retry path works |
| R4 | Reconciliation vs sandbox settlement list | Missing/extra/mismatched rows flagged in report |
| R5 | Double refund attempt (concurrent) | Exactly one refund |
