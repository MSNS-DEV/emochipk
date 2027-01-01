# Safepay webhooks

Endpoint: `POST /api/webhooks/safepay`
(`app/api/webhooks/safepay/route.ts`). `GET` returns a health payload.

## Signature verification

- HMAC-SHA256 over the **raw request body** with
  `SAFEPAY_WEBHOOK_SECRET`, compared in constant time
  (`SafepayService.verifyWebhookSignature` in `lib/payment/safepay.ts`).
- Signature header: `x-sfpy-signature` (fallback `x-signature`).
- Missing/invalid signature, missing secret, or malformed JSON/schema
  → `400`, no state change. Verification fails closed.
- The secret lives only in tenant/server env. Never commit it, paste it
  in chat, or log it. Rotate it in the Safepay dashboard + env together.

## Processing policy

After signature + schema checks, the order is matched by order number
(`metadata.order_id` / `order_id`) or tracker (`token` / `tracker`
against `PaymentTransaction.transactionReference`). The transition is
decided by the pure policy in `lib/payment/webhook-policy.ts` **before**
any mutation:

| Situation | Result |
|---|---|
| `PAID`, amount matches order total (PKR or paisa), currency PKR/absent | Order → `PROCESSING` + `PAID_DIGITAL`; transaction → `CAPTURED`; Meta CAPI Purchase fired once |
| Duplicate `PAID` (already `PAID_DIGITAL`) | No-op, `200 {processed:false, reason:"already_paid"}` |
| `FAILED` after `PAID` (out of order) | No-op — a paid order is never downgraded; transaction row is not rewritten |
| `FAILED` on unpaid order | Order → `CANCELLED` + `UNPAID`, inventory restored, transaction → `FAILED` |
| Duplicate `FAILED` (already `CANCELLED`) | No-op — inventory is **not** restored twice |
| `PAID` with amount ≠ order total | **Held**: logged for review, `200 {held:true, reason:"amount_mismatch"}`, no state change, never fulfilled |
| `PAID` with currency ≠ PKR | Held, `reason:"currency_mismatch"` |
| `PAID` for a cancelled order | Held, `reason:"paid_after_cancelled"` — refund or reinstate manually, never auto-fulfil |
| Gateway event for a COD order | Held, `reason:"gateway_event_for_cod_order"` — COD flow is never moved by a webhook |
| Unknown state | Ignored, acknowledged, no state change |
| No matching order | Logged, acknowledged `200`, no state change (stops gateway retry storms; investigate from logs) |

Notes and limits:

- If the payload carries **no amount**, the transition applies but is
  logged as unverified. Once the real Safepay sandbox payload shape is
  confirmed to always include amount, tighten the policy to hold
  amount-less `PAID` events.
- There is no event-ID dedupe table and no replay-timestamp check;
  idempotency rests on order/payment status (above) plus the unique
  `PaymentTransaction.transactionReference`. Add a dedupe table if
  Safepay starts sending event IDs, and a timestamp window if it sends
  signed timestamps.
- Held events return `200` deliberately: retrying will not fix a
  mismatch. Triage is via the `HELD for review` log line — see
  [runbook.md](./runbook.md).
- Raw gateway payload is stored on the transaction
  (`gatewayRawResponse`) for audit. It must never contain card PAN/CVV;
  only last4/scheme/BIN metadata is kept (SAQ-A posture, hosted
  checkout — card data never touches this server).

## Automated coverage

`tests/payment.test.ts` covers signature accept/reject/tamper,
fail-closed secret, duplicate `PAID`, `FAILED`-after-`PAID`, duplicate
`FAILED`, amount match in PKR and paisa, amount/currency mismatch
holds, paid-after-cancelled, COD-order events, and unknown states —
all without credentials or a database. Run `npm run test:unit`.
