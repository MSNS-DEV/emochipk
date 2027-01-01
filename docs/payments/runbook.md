# Payments runbook

## Roll back a payment method

Set its flag to `"false"` and redeploy
(`NEXT_PUBLIC_PAYMENT_ENABLE_JAZZCASH` / `_EASYPAISA` / `_RAAST`).
New checkouts can no longer select it and the API rejects it;
in-flight gateway orders still resolve via webhook. COD and CARD have
no flag — taking card offline means removing it from checkout in code
and is a deliberate, reviewed change, not a flag flip.

## Held-for-review webhook triage

Search logs for `[Safepay Webhook] HELD for review`. Each line carries
order number, gateway state, and reason:

| Reason | Meaning | Action |
|---|---|---|
| `amount_mismatch` | Gateway amount ≠ server order total | Compare Safepay dashboard amount with the order total (check BIN-discount gap and COD fee). Do not fulfil until the difference is explained; refund via Safepay if the customer was charged the wrong amount. |
| `currency_mismatch` | Non-PKR currency on a PKR order | Do not fulfil. Escalate to Safepay support with the tracker ID. |
| `paid_after_cancelled` | Money captured for a cancelled order | Either reinstate + fulfil with admin approval, or refund in Safepay. Never leave captured-and-cancelled unresolved. |
| `gateway_event_for_cod_order` | Webhook landed on a COD order | Check for a mismatched tracker/order number; COD collection proceeds normally unless a real duplicate charge exists. |

Held orders keep their pre-webhook status. There is no admin held
queue yet — the log line plus the `held:true` webhook response are the
record. Record the resolution in the order notes.

## Customer paid but order not confirmed

1. Find the order and its `PaymentTransaction` rows (tracker =
   `transactionReference`).
2. Check Safepay dashboard for the tracker state and amount.
3. Check webhook logs for the order number: invalid signature (secret
   mismatch — rotate dashboard + env together), no matching order
   (identifier mismatch), held (above), or no delivery at all
   (replay/resend from Safepay if supported).
4. Never mark paid from a screenshot or the return URL alone. If
   Safepay confirms capture for the exact order total and the webhook
   cannot be redelivered, an admin may set `PROCESSING` +
   `PAID_DIGITAL` manually with an audit note naming the tracker.

## Gateway outage / initiation failures

Session initiation errors surface as a checkout error; the order stays
`PENDING` + `UNPAID` and nothing is fulfilled. Customers can retry or
choose COD. Stale unpaid card orders accumulate until an expiry sweep
exists — cancel them in admin after confirming no capture in Safepay
(cancelling restores nothing automatically for unpaid orders; check
inventory if the order reserved stock).

## Secrets

Safepay keys and the webhook secret live only in server/tenant env,
entered through secure entry. Never in the repo, chat, docs, or logs.
Sandbox and live keys are different values for different environments;
live keys and any live payment need separate explicit approval.
Escalation contacts are roles, not credentials: store admin (order
state), Safepay support (gateway state, quote tracker IDs only).
