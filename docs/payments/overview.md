# Payments overview

Executive Mochi collects money two ways today. Everything else is gated
off until a gateway actually collects for it.

| Method | Collection flow | Checkout | Order state on create |
|---|---|---|---|
| COD | Courier collects cash; verification call before dispatch | Shown | `PENDING_VERIFICATION` + `COD_PENDING_COLLECTION`, +PKR 50 COD fee in the server-computed total |
| CARD | Safepay hosted checkout (3DS), confirmed by signed webhook | Shown | `PENDING` + `UNPAID` → `PROCESSING` + `PAID_DIGITAL` on webhook |
| JazzCash / Easypaisa / Raast | **None yet** — no gateway integration | Hidden unless flag on | API rejects order creation unless flag on |
| Store credit / loyalty points | **None yet** as a payment method | Not offered | API rejects unless flag on |

## Method gating

`lib/payment/methods.ts` is the single source of truth, used by both the
checkout UI and `order.create`:

- COD and CARD are always enabled.
- `NEXT_PUBLIC_PAYMENT_ENABLE_JAZZCASH` / `_EASYPAISA` / `_RAAST`
  (exactly `"true"`) show the method at checkout and allow the API to
  accept it. `PAYMENT_ENABLE_STORE_CREDIT` / `PAYMENT_ENABLE_LOYALTY_POINTS`
  are the server-only equivalents.
- Rollback for a misbehaving method is flipping its flag off and
  redeploying. In-flight gateway orders still resolve via webhook;
  only new checkouts are blocked.
- Never flip a flag on before the gateway behind it can collect,
  confirm by webhook, and refund. A selectable-but-uncollectable method
  creates `UNPAID` orders with no collection path.

## What confirms an order

Only a signature-verified Safepay webhook confirms a card payment
(`app/api/webhooks/safepay/route.ts` + `lib/payment/webhook-policy.ts`).
The browser return URL never marks an order paid. See
[webhooks.md](./webhooks.md).

## Order totals

Totals are always recomputed server-side from DB prices
(`computeOrderTotal`): subtotal − coupon discount + shipping
(PKR 250, free ≥ PKR 5,000) + PKR 50 COD fee for COD only. Client-sent
totals/discounts are ignored.

Known gap: the bank BIN discount shown at checkout is **not** folded
into the stored order total or the Safepay session amount, so a card
customer can be charged more than the discounted total displayed.
Fix by recomputing the BIN discount server-side in
`payment.initiateCardSession` (and recording it on the order) before
promoting bank campaigns. Tracked in the test matrix (P5).

## State machine (target)

```
UNPAID ──initiate──▶ INITIATED (PaymentTransaction row)
                        ├─ signed webhook PAID, amount matches ─▶ PAID_DIGITAL / PROCESSING
                        ├─ signed webhook FAILED ───────────────▶ order CANCELLED, inventory restored once
                        └─ amount/currency mismatch, PAID after
                           cancel, gateway event for COD order ─▶ HELD for review (logged, no state change)
COD: PENDING_VERIFICATION + COD_PENDING_COLLECTION, no gateway state.
```

There is no `HELD_FOR_REVIEW` status in the schema yet; held events are
logged (`[Safepay Webhook] HELD for review: ...`) and acknowledged with
`held: true` in the response. Adding the status + admin queue is a
follow-up migration. Refunds and reconciliation are not implemented —
see [refunds-reconciliation.md](./refunds-reconciliation.md).

## Docs in this folder

- [safepay-sandbox.md](./safepay-sandbox.md) — sandbox setup + test matrix
- [webhooks.md](./webhooks.md) — signature, idempotency, ordering policy
- [refunds-reconciliation.md](./refunds-reconciliation.md) — current state + plan
- [runbook.md](./runbook.md) — rollback, held-order triage, outages
- [test-report-template.md](./test-report-template.md) — evidence format
