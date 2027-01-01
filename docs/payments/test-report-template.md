# Payment test report — <YYYY-MM-DD>

Copy this file per sandbox run. IDs only: never paste secrets, card
numbers, signatures, or webhook secrets into a report.

- Branch / commit:
- Environment: **sandbox** (explicitly confirm; never production)
- Date/time (PKT):
- Tester:
- Safepay merchant: sandbox (wallets enabled? Raast enabled?)
- Automated suite: `npm run test:unit` → pass/fail, test count

## Results

| Case | Result | Order ID / number | Sandbox transaction (tracker) ID | Final order / payment state | Evidence (screenshot / log excerpt, secrets redacted) |
|---|---|---|---|---|---|
| P1 card success | | | | | |
| P4 COD | | | | | |
| F1 decline | | | | | |
| W1 duplicate webhook | | | | | |
| W4 invalid signature | | | | | |
| W6 amount mismatch | | | | | |
| G1 gating (flags off) | | | | | |
| G3 rollback drill | | | | | |
| …add every case run from safepay-sandbox.md… | | | | | |

## Known fails / skipped

List every failing or skipped case with severity and reason. No case
is silently skipped; "not in scope" needs the reason (e.g. Raast not
enabled on the sandbox merchant).

## Follow-ups

- [ ] Bugs filed (links)
- [ ] Docs updated where behaviour differed from docs/payments/*
- [ ] No live payment was made; no production env or DB was touched
