# Smart Business Finance

Shared expense, ownership and settlement tracking for business partners. Next.js 15 (App Router) + Supabase + Resend, packaged for Android with Capacitor.

## Status

| Stage | State |
|---|---|
| 1. Next.js foundation, Supabase SSR auth | Done: sign-in, sign-up, session middleware, dashboard |
| 2. Schema, RLS, private storage | Done and tested against PostgreSQL 16 (see `tests/db_smoke.sql`) |
| 3. Partners, ownership, investments | Database and `record_ownership` done. UI pending |
| 4. Expenses and custom allocations | Atomic expense/payment entry, equal allocations, and live totals implemented |
| 5. Screenshot OCR and duplicates | On-device OCR, editable confirmation, duplicate checks, and post-confirmation cleanup implemented |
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

## Authentication emails (Resend SMTP)

Sign-up confirmation and password-reset emails are sent by **Supabase Auth**, not by this app's code. Until you configure custom SMTP, Supabase uses its built-in test mailer. That mailer sends only a few emails per hour and only to members of your Supabase organization, which causes "email rate limit exceeded" (HTTP 429, code `over_email_send_rate_limit`). Code cannot fix this. You must configure the settings below in the Supabase Dashboard. **Keep "Confirm email" turned on.** Never disable it as a workaround.

### 1. Resend
1. In Resend, add and verify your sending domain (DNS records). A subdomain such as `auth.yourdomain.com` keeps its reputation separate.
2. Create an API key with **Sending access**. Name it something like `supabase-auth`.

### 2. Supabase Dashboard
Authentication → **Emails → SMTP Settings** (labelled Project Settings → Auth in older dashboards). Enable **Custom SMTP** and enter:

| Field | Value |
|---|---|
| Sender email | An address on your verified domain, e.g. `no-reply@auth.yourdomain.com` |
| Sender name | Smart Business Finance |
| Host | `smtp.resend.com` |
| Port | `465` (SSL) or `587` (STARTTLS) |
| Username | `resend` |
| Password | The Resend API key (`re_...`) |

Then:
- Authentication → **Rate Limits**: raise "emails sent per hour" to match your partner count. Custom SMTP starts with a low default.
- Authentication → **Sign In / Providers → Email**: keep **Confirm email** enabled.
- Authentication → **URL Configuration**: set **Site URL** to your Vercel URL and add `https://YOUR-APP.vercel.app/auth/callback` (and `http://localhost:3000/auth/callback` for development) to **Redirect URLs**.
- Authentication → **Email Templates**: the default templates work. If you edit them, keep the `{{ .ConfirmationURL }}` link.
- In Vercel set `APP_URL` to the same site URL so links in emails point at the right place.

### 3. Keep auth and expense emails separate
| | Auth emails | Expense notifications |
|---|---|---|
| Sent by | Supabase Auth through SMTP | `supabase/functions/send-emails` through the Resend API |
| Credential lives in | Supabase Dashboard SMTP settings | Supabase function secrets (`RESEND_API_KEY`, `EMAIL_FROM`) |
| Sender | `no-reply@auth.yourdomain.com` | `notify@yourdomain.com` |

Use two separate Resend API keys so each can be revoked on its own, and two sender addresses so a problem with one stream does not affect the other.

### How the app handles limits
- Any 429 or `over_email_send_rate_limit` response shows a message and a live countdown instead of a raw error.
- Sign-up, resend and reset share one 60-second cooldown stored in an HttpOnly cookie, and the buttons disable while a request runs, so repeat clicks never reach Supabase. This is a convenience layer. Supabase's own limits are the real enforcement.
- After sign-up the confirmation screen offers **Resend confirmation email** with a countdown. Logging in with an unconfirmed address offers it too.
- Supabase never creates a second account for an address that already exists. The app detects this and shows the same neutral message, so the form cannot be used to discover which emails are registered.
- Reset requests always answer "If an account exists for that email, we sent a reset link."

### Testing it end to end (after SMTP is configured)
1. Open `/signup`, register with a real inbox. Confirm a message arrives from your domain, with Resend showing it as delivered.
2. Click the link. You land on `/dashboard` signed in.
3. Sign out and in again at `/login`.
4. Open `/forgot-password`, request a link, click it, set a new password at `/reset-password`, then sign in with it.
5. Sign up again with the same address. No second account or email is created, and a neutral message shows.
6. Click Resend repeatedly. The button stays disabled for the countdown.

Logic for every one of these flows is covered by `tests/auth.test.ts` using a simulated Supabase client. Real email delivery can only be checked with the steps above.

## Expense notification emails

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
- Only confirmed successful transactions create expenses and count as successful payments.
- OCR intake is approved atomically with the expense and transaction; the screenshot is removed after confirmation.

## Security

RLS is on for every table. `partner_security_settings` and `claim_outbox` are service-role only. Screenshots live in a private bucket scoped by business ID. Keep `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY` and any OCR keys server-side only.

## Deploy (Vercel)

Import the repo, set the variables from `.env.example`, deploy.

## Automatic proof intake and team invitations (feature branch)

The `feat/automatic-payment-ocr-team-review` branch adds automatic browser-side Tesseract.js OCR on file selection, with PDF.js rendering for the first three PDF pages. No OpenAI API key or paid OCR service is used. OCR values are suggestions only; blank fields mean "Not detected" and confidence numbers are pattern heuristics, not authenticity scores. A screenshot never proves settlement by itself.

### Database changes
Apply migrations `0005_team_invitations_and_intake_review.sql` and `0006_expense_intake_audit.sql` after the existing intake migration. They add one-time invitation hashes, owner-authorized invite RPCs, a three-active-member limit, review metadata, and append-only evidence audit events. They do not remove or rewrite existing financial records.

### Inviting partners
The owner creates a seven-day single-use link from the Team section. Invitees must sign in or create an account before joining. The invitation link does not bypass business membership checks or RLS. Anonymous guest dashboard access is intentionally not enabled.

### Current boundary
OCR, editing and saving a review are implemented, but this branch does not yet convert a reviewed intake into a posted expense/payment. That posting operation must capture an explicit payer and custom allocation percentages and be committed atomically with the existing `save_expense` RPC, with owner approval and duplicate checks. Until that workflow is implemented, uploads remain pending review and are excluded from financial totals. Do not manually treat the OCR status as a completed expense.


## Partnership model (equal members)

All active business members are equal partners. There is no owner approval workflow or owner-only approval action. The legacy database role on the original creator is historical setup metadata and does not make business decisions for the partners.

The intended payment workflow is: a partner uploads evidence, checks/corrects OCR results, selects the payer and allocation percentages, and confirms the expense. The existing atomic `save_expense(p_business, payload)` RPC is the posting path to preserve duplicate checks, allocations, payment records, journal entries, receipts and notifications.

**Important:** the current OCR intake form saves review details only; it does not yet call `save_expense`. Until that confirmation flow is implemented and tested, uploads remain intake evidence and do not change expense or payment totals. Do not enable owner-only invite restrictions; invitation access must be aligned with the equal-partner model.


## AI payment proof scanning

The intake scanner first runs local OCR, then (when configured) sends the original image/PDF and OCR text to an authenticated server route for AI vision extraction. It extracts amount, payment status, UTR/reference, date/time, sender/receiver names, UPI identifiers, bank/app and purpose, with per-field confidence and missing-field warnings. The AI output always remains **unverified screenshot evidence** and requires the uploader to review it; it is not bank confirmation.

To enable AI extraction, add `OPENAI_API_KEY` as a **server-only** environment variable in Vercel (never use a `NEXT_PUBLIC_` prefix). Optionally set `OPENAI_FINANCIAL_OCR_MODEL`; default is `gpt-4.1-mini`. API usage is billed separately by the provider. Without the key, local OCR still works and the UI clearly reports that AI is not configured. The API route requires a signed-in user, limits files to 10 MB, accepts JPG/PNG/WEBP/PDF, disables response storage, and never exposes the key to the browser.
