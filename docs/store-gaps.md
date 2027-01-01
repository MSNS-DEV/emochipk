# Store gaps: account orders/addresses, password reset, coupons

## Account orders
`/account/orders` now reads real orders via `api.order.getMyOrders`
(paginated, own orders only) and links to the existing order-detail page.
No more `mockOrders`.

## Addresses
`/account/addresses` is wired to `api.customer.getAddresses/addAddress/
updateAddress/deleteAddress` (IDOR-checked server-side). First address
becomes default; setting a default is transactional; deleting the default
promotes the next address. Checkout prefills from the saved default address.
`Address.apartment` is now a real column.

## Password reset
- `POST user.requestPasswordReset { email }` — always answers generically
  (no account enumeration), max 3 tokens/hour/account, previous tokens
  invalidated. Raw token (32 random bytes) is emailed once; only its
  SHA-256 hash is stored (`password_reset_tokens`), 1-hour expiry.
- `user.resetPassword { token, newPassword }` — single-use claim inside a
  transaction, bcrypt(12), sets `users.passwordChangedAt`, invalidates all
  other tokens. Existing JWTs issued before the change are rejected in the
  NextAuth `jwt` callback (also covers deactivated accounts).
- Pages: `/forgot-password` (email form) → `/reset-password?token=…`.
  WhatsApp remains a support fallback only.
- **Delivery requires env**: `RESEND_API_KEY` + `EMAIL_FROM`
  (verified-domain sender; optional `PASSWORD_RESET_FROM_EMAIL` override).
  Without them no email is sent and nothing is logged except a warning —
  set these in the tenant env before announcing the feature.

## Coupons
DB-backed engine replacing the hardcoded `WELCOME10/MOCHI20/EID500` maps
in cart + order router:
- `coupons` (code, type, value, cap, min subtotal, window, active,
  total/per-customer limits, usedCount) + `coupon_redemptions`
  (one per order) + `orders.couponCode/couponId`.
- Cart validates via `api.coupon.validate` (subtotal recomputed server-side
  from variant IDs); the returned rule re-prices the cart as quantities
  change. The public "Try: …" hint was removed from the cart page.
- `order.create` ignores client `discountAmount`, re-validates, then claims
  the coupon inside the order transaction under a per-coupon advisory lock
  so limits hold under concurrency. Cancelling an order releases it.
- Admin UI: `/admin/coupons` (create, activate/deactivate, usage counts);
  `coupon.list/create/update/setActive` are admin-only.
- Migration seeds the three legacy codes as **active** DB rows to avoid
  breaking existing customers — deactivate any that should not be public.
- Bank BIN discount is *not* folded into the coupon discount (payment flow
  owns it); previously checkout added both into `discountAmount` and the
  server silently capped it to the coupon amount.

## Migration
`prisma/migrations/20270101120000_store_gaps_account_coupons_reset` is
idempotent (`IF NOT EXISTS`, guarded FK/enum creation) because this DB has
also been managed with `db push`. Apply with `prisma migrate deploy`
(or the tenant's normal migration path) **before** deploying this code —
order creation and address pages query the new columns/tables.

## Tests
`npm run test:unit` — coupon evaluation + reset-token lifecycle
(`tests/store-gaps.test.ts`, also wired into CI).
