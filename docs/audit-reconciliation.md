# Audit log, notification log & reconciliation

Admin-only (`ADMIN` role, re-checked server-side on every procedure).
UI: **Admin → Notification Log / Audit Log / Reconciliation**.
API: tRPC `ops.audit.*`, `ops.notifications.*`, `ops.reconciliation.*`.

## Audit log

- `AuditLog` is append-only; app code only inserts. Corrections are new rows.
- `lib/audit.ts` `writeAudit(tx, …)` must be called with the transaction
  client so the audit row commits/rolls back with the mutation.
- `before`/`after` contain changed fields only (`diffFields`), redacted:
  passwords/tokens/secrets/card data are dropped, phone/email masked.
- Instrumented today: order status change + cancel, staff user create/update,
  notification resend, reconciliation run + resolve. New admin mutations
  should call `writeAudit` the same way (actor from `actorFromSession`).
- System/webhook actors use `actorType: SYSTEM|WEBHOOK` with a `source`.

## Notification log (read model)

- `NotificationLog` / `NotificationSettings` are identical to the Phase 1
  WhatsApp lane (PR #8) — sending, templates and settings belong there; this
  lane owns the viewer. The migration is idempotent, so both can apply.
- List/summary/for-order views mask recipients and never return body params.
- Resend (FAILED only) creates a **new** QUEUED row with a
  `:resend:<n>` idempotency-key suffix; the failed row stays as history.
  The resend itself is audit-logged.

## Reconciliation (internal, read-and-flag)

`lib/reconciliation.ts` is pure and unit-tested; `runNow` scans orders,
payment transactions and store credits, then creates/refreshes OPEN
`ReconciliationItem` rows by `dedupeKey`. Re-runs never duplicate items and
never reopen RESOLVED/IGNORED ones. Nothing auto-mutates orders or payments —
a human fixes the underlying record and resolves with a note (required).
CRITICAL items cannot be ignored.

Checks: `captured_not_marked_paid`, `paid_without_transaction`,
`amount_mismatch` (exact minor units), `duplicate_paid`,
`refund_exceeds_paid`, `refunded_without_transaction`,
`transaction_without_order`, `stuck_prepaid` (non-COD UNPAID > 24h),
`cod_unremitted` (delivered COD unsettled > 14 days; CRITICAL > 30),
`cod_settled_not_delivered`, `store_credit_inconsistency`.

Dashboard: unremitted COD cash total + aging buckets (0–7/8–14/15–30/30+)
+ per-courier split, open items by severity, stuck prepaid count, last runs,
30-day payments report by gateway/status.

## Not in this lane

Gateway settlement / courier remittance CSV import (needs confirmed file
formats + fee schedules), WhatsApp sending/templates (Phase 1), CSV export,
cron scheduling of `runNow` (run manually from the dashboard for now).
