# Smart Business Finance

Shared expense, ownership and settlement tracking for business partners. Next.js 15 (App Router) + Supabase + Resend, packaged for Android with Capacitor.

## Status

| Stage | State |
|---|---|
| 1. Next.js foundation, Supabase SSR auth | Done: sign-in, sign-up, session middleware, dashboard |
| 2. Schema, RLS, private storage | Done and tested against PostgreSQL 16 (see `tests/db_smoke.sql`) |
| 3. Partners, ownership, investments | Database and `record_ownership` done. UI pending |
| 4. Expenses and custom allocations | `save_expense` RPC and allocation maths done. Entry UI pending |
| 5. Screenshot OCR and duplicates | Parser tested (`lib/ocr/parse.ts`) and duplicate constraints done. OCR engine and upload UI pending |
| 6. Partner emails | Outbox, worker (`supabase/functions/send-emails`), retries and logs written. Not yet run against live Resend |
| 7. Settlements, reports | Settlements table and balance view done. Reversal entries, reports and exports pending |
| 8. Android (Capacitor) | Pending. Needs the web UI first |
| 9. Deployment | See below |

Nothing here is verified against a live Supabase project or Resend yet.

## Setup

1. `cp .env.example .env.local` and fill in values. Never commit it.
2. Create a Supabase project (region `ap-south-1`, Mumbai). Run `supabase/migrations/*.sql` in order via the SQL editor or `supabase db push`.
3. Create your business: sign up in the app, then in the SQL editor run `select create_business('Your business');` as that user. Add partners as members.
4. `npm install && npm run dev`

## Tests

`npm test` runs the logic tests (allocation, balances, ownership, PIN, OCR parser).
Database rules: run `supabase/migrations/*.sql` on a scratch Postgres, then `tests/db_smoke.sql`.

## Emails

Every `save_expense` call writes one outbox row per other active partner inside the same transaction as the expense, so an email failure never loses a record. The edge function claims due rows, sends through Resend with an idempotency key, logs each attempt, and retries with backoff up to 6 times.

```
supabase functions deploy send-emails
supabase secrets set RESEND_API_KEY=... EMAIL_FROM="Name <notify@your-domain.com>"
```
Schedule it every minute with pg_cron + pg_net or the Supabase scheduler. Verify your sending domain in Resend first.

## Financial rules enforced in the database

- Money is `numeric(14,2)`. Allocations must total 100% and the full amount.
- Expenses, allocations, payments, settlements, capital and journal rows cannot be updated or deleted. Corrections will be reversal entries.
- Journal entries must balance. Every financial insert is written to `audit_logs`.
- Payments (who paid) are separate from allocations (who bears the cost). Settlements never create expenses.
- Ownership only changes through `record_ownership` and must total 100%.
- Duplicate payments are rejected by reference ID or screenshot hash.
- OCR data is stored with `evidence_level = screenshot_unverified`. It is not proof of payment.

## Security

RLS is on for every table. `partner_security_settings` and `claim_outbox` are service-role only. Screenshots live in a private bucket scoped by business ID. Keep `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY` and any OCR keys server-side only.

## Deploy (Vercel)

Import the repo, set the variables from `.env.example`, deploy.
