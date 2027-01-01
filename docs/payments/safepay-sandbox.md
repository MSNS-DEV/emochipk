# Safepay sandbox testing

Sandbox only. No live keys, no real cards, no production database.
Live cutover (including a PKR 1 live test per method) is a separate,
explicitly approved step — not part of this testing lane.

## Environment (names only — values via secure entry / tenant env)

| Variable | Purpose |
|---|---|
| `SAFEPAY_ENVIRONMENT` | `sandbox` (default) or `production`. Anything other than `production` uses sandbox endpoints. |
| `SAFEPAY_API_KEY` | Sandbox merchant secret for session initiation (`X-SFPY-MERCHANT-SECRET`). |
| `SAFEPAY_WEBHOOK_SECRET` | HMAC secret for webhook verification; must match the webhook config in the Safepay sandbox dashboard. |
| `NEXT_PUBLIC_PAYMENT_ENABLE_JAZZCASH` / `_EASYPAISA` / `_RAAST` | Method gating flags; keep `"false"` until that method is backed by Safepay (or another gateway) and sandbox-proven. |
| `NEXT_PUBLIC_APP_URL` / `NEXTAUTH_URL` | Base URL for return/cancel URLs. |

Behaviour without keys: with no `SAFEPAY_API_KEY` and a non-production
environment, session initiation returns a simulated redirect
(`simulated=true`) so checkout UI can be exercised locally. That path
never marks anything paid — confirmation still requires a webhook.
In production a missing key throws instead of simulating.

Also needed for a full sandbox run: a non-production database, a
non-production admin account, Safepay sandbox test cards/wallet test
accounts (from Safepay's sandbox docs/dashboard — do not invent card
numbers in docs or code), and written confirmation from Safepay of
whether wallets and Raast are enabled on the merchant account. That
answer decides whether P2/P3 below are in scope at all.

## Webhook delivery to a local/dev instance

Point the Safepay sandbox webhook at
`https://<your-tunnel-host>/api/webhooks/safepay` (any HTTPS tunnel to
the dev server). Verify the tunnel host is not production before
sending test events. Signature failures return `400` — check the
webhook secret matches before debugging payload shape.

## Test matrix

Automated = covered by `npm run test:unit` (`tests/payment.test.ts`),
no credentials needed. Manual = sandbox run with evidence captured per
[test-report-template.md](./test-report-template.md).

### Happy paths
| # | Case | Coverage |
|---|---|---|
| P1 | Card success, 3DS pass → webhook → `PAID_DIGITAL`/`PROCESSING`, one transaction row | Manual |
| P2 | Wallet success via Safepay hosted checkout (only if enabled on merchant) | Manual, if in scope |
| P3 | Raast via Safepay (only if enabled on merchant) | Manual, if in scope |
| P4 | COD: `PENDING_VERIFICATION` + `COD_PENDING_COLLECTION`, +PKR 50 fee, no gateway session | Automated (state/fee/total) + manual checkout |
| P5 | BIN discount: discounted total is what is charged | **Known fail** — discount displayed but not charged (see overview.md); manual until fixed |
| P6 | Store credit + card remainder | Not implemented as a payment method; gated off |
| P7/P8 | Guest / logged-in card success, order tracking/account visibility | Manual |

### Failure paths
| # | Case | Coverage |
|---|---|---|
| F1 | Card decline → `FAILED`, order cancelled, inventory restored, retry = new order/attempt | Policy automated; end-to-end manual |
| F2 | 3DS failure/abandon → no confirmation | Manual |
| F3 | Abandon hosted checkout → order stays `PENDING`/`UNPAID`, no fulfilment | Manual; expiry job not implemented — stale unpaid orders need a sweep |
| F4 | Insufficient-funds sandbox card → `FAILED`, reason stored, no PAN anywhere | Manual |
| F5 | Gateway initiation error/timeout → clear error, no orphan paid order | Manual |
| F6 | Retry after failure then success → two transaction rows, confirmed once | Manual |

### Webhook robustness
| # | Case | Coverage |
|---|---|---|
| W1 | Duplicate success webhook ×3 → one transition, no double side effects | Automated (policy) |
| W2/W3 | Delayed webhook / webhook before redirect → confirming state, then paid | Manual |
| W4 | Invalid HMAC → `400`, no state change | Automated |
| W5 | Tampered amount in body → signature fails | Automated |
| W6 | Valid signature, amount mismatch → held, never paid | Automated (policy) |
| W7 | Unknown order/tracker → logged, acknowledged, no crash | Manual (route) |
| W8 | `FAILED` after `PAID` → paid order not downgraded | Automated |
| W9 | `PAID` after cancellation → held for review (policy decision) | Automated |
| W10 | Replay with stale timestamp | Not implemented — no signed timestamp known; revisit with real payload |

### Gating and regression
| # | Case | Coverage |
|---|---|---|
| G1 | Wallet/Raast flags off → absent at checkout, API rejects direct order-create | Automated (gate) + manual API check |
| G2 | Flag on for a sandbox-backed method → appears and completes | Manual, only with a real backing gateway |
| G3 | Rollback drill: flag off mid-test → new checkouts blocked, in-flight resolves via webhook | Manual |
| G4 | COD regression: fee, verification note, statuses, courier flow unchanged | Automated (fee/state/total) + manual |
| G5 | Checkout/order-create rate limiting | Not implemented — follow-up |
| G6 | Client-sent total/discount ignored; server recomputes | Automated (total) + code-enforced coupon recompute |

Refunds/reconciliation cases (R1–R5) live in
[refunds-reconciliation.md](./refunds-reconciliation.md); none are
implemented yet.
