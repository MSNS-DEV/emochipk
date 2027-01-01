# Phase 1 — Security, WhatsApp notifications, Safepay hardening

Status: implemented on `feat/phase1-security-whatsapp-safepay`; merge, migration
apply, deploy, and any live cutover each need H470H's explicit approval.
No secret values live in this repo — credentials go in the Syncbay tenant
environment (or secure entry) only.

## 1. Security: seed credentials

- Hardcoded admin/branch-manager passwords removed from `prisma/seed.ts`,
  `prisma/seed.mjs`, `scripts/seed-pg.mjs`, and the generator
  `scripts/parse-stocktaking.mjs`. Re-seeding never resets an existing user's
  password and never logs credentials.
- Creating those users now requires `SEED_ADMIN_PASSWORD` /
  `SEED_BRANCH_MANAGER_PASSWORD` (min 12 chars) in the environment.
- **Action for H470H:** the old default was committed to git history, so treat
  it as compromised — rotate the production admin and branch-manager passwords
  and confirm. This PR cannot rotate production credentials.

## 2. Payment gating + Safepay

- Only methods with a live gateway may create an order. Default enabled:
  `COD,CARD`. JazzCash/Easypaisa/Raast/store-credit/loyalty are rejected
  server-side in `order.create` and shown disabled ("Coming soon") at
  checkout, instead of creating UNPAID orders nobody collects.
- Enable a method only after its gateway is proven live:
  `PAYMENTS_ENABLED_METHODS=COD,CARD,JAZZCASH` (COD is always allowed).
- CARD orders require Safepay configured in production
  (`SAFEPAY_API_KEY`, `SAFEPAY_WEBHOOK_SECRET`, `SAFEPAY_ENVIRONMENT`).
- Webhook (`/api/webhooks/safepay`) remains the only path that marks an order
  paid; it now also verifies amount/currency against the order total when the
  payload carries them, ignores duplicate FAILED events for cancelled orders
  (no double inventory restore), and `initiateCardSession` only accepts CARD
  orders and reuses a fresh transaction row on retry.
- Rollback for a bad method: remove it from `PAYMENTS_ENABLED_METHODS`.

### Safepay go-live checklist (separate approval)
1. Confirm merchant account + rates in writing; confirm whether wallets/Raast
   are enabled on the account before enabling those methods.
2. Sandbox matrix: success, decline, 3DS fail, delayed/duplicate webhook,
   amount mismatch, refund, COD unchanged.
3. Set production keys in tenant env, `SAFEPAY_ENVIRONMENT=production`.
4. PKR 1 live test per enabled method + reconciliation check.

## 3. WhatsApp notifications (Meta Cloud API, direct)

Off until configured: with no credentials, order flows enqueue `SKIPPED` log
rows and nothing sends; checkout never blocks or fails on WhatsApp.

### Prerequisites (H470H)
- Meta Business verification, a dedicated WhatsApp number (cannot be active
  in the WhatsApp app), a payment method on the Meta account (Pakistan
  utility templates are billed per delivered message), display-name approval.
- Utility templates approved in Meta Business Manager with these names and
  positional body parameters (rename via `WHATSAPP_TEMPLATE_<EVENT>` env):
  - `order_confirmed` / `cod_verification` / `payment_confirmed`:
    {{1}} customer name, {{2}} order number, {{3}} total (PKR)
  - `order_shipped`: {{1}} name, {{2}} order number, {{3}} courier, {{4}} AWB/tracking
  - `out_for_delivery`: {{1}} name, {{2}} order number, {{3}} total
  - `delivered` / `return_update`: {{1}} name, {{2}} order number
  - `admin_new_order`: {{1}} order number, {{2}} total, {{3}} payment method, {{4}} city
- Confirm the one correct public wa.me number: the floating button and the
  help/forgot-password links currently use two different hardcoded numbers.
  The button now reads `NEXT_PUBLIC_WHATSAPP_NUMBER` (fallback: its current
  number); unify the rest once confirmed.

### Environment (tenant env only)
`WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`,
`WHATSAPP_WEBHOOK_VERIFY_TOKEN`, optional `WHATSAPP_API_VERSION`,
`NEXT_PUBLIC_WHATSAPP_NUMBER`. Point Meta's webhook at
`https://executivemochi.pk/api/webhooks/whatsapp` and schedule
`GET /api/cron/whatsapp-notifications` (Bearer `CRON_SECRET`) every few
minutes to drain the outbox.

### How it works
- `order.create` enqueues customer confirmation (COD: verification) + staff
  new-order alerts; status changes enqueue shipped/out-for-delivery/
  delivered/return updates; a paid Safepay webhook enqueues payment
  confirmation. One row per order+event+recipient (idempotent).
- Admin: `/admin/settings/notifications` — master switch, per-event toggles,
  staff numbers, test send, recent log, sent-this-month counter.
- Webhook verifies `X-Hub-Signature-256`, records delivery/read status, and
  turns inbound CONFIRM/CANCEL replies into an order note for admin approval
  (never auto-confirms/cancels).
- Checkout carries a WhatsApp opt-in checkbox (default on, transactional).
- Rollback: disable in admin settings or unset the token; queued rows stay
  unsent and no order flow is affected.

### Database
Additive migration `20270101120000_phase1_notifications`
(`notification_settings`, `notification_logs`, `orders.whatsappOptIn`).
Apply with approval before/with deploy; settings default to disabled.
