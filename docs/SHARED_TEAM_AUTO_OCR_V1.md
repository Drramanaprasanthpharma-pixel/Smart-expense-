# Shared team dashboard + automatic payment reading (v1)

## What changed
1. **Automatic reading.** Choosing a screenshot uploads it privately and reads it at once (free, in the browser). No Scan button.
   Detected: amount, receiver name, receiver UPI ID, payer UPI ID, transaction ID / UTR, date and time, status, payment app or bank.
2. **Review screen** (`/dashboard/review/<id>`). Original screenshot beside the details. Every field is editable, shows a
   confidence badge (High / Check this / Low / Not detected / Edited by you). Undetected fields say "Not detected" and are never guessed.
   Nothing is recorded until a person presses **Confirm and record expense**, and only a *Successful* payment can be recorded.
3. **Shared dashboard.** Everyone in the business sees the same totals, pending reviews, recent transactions, proof uploads and partner
   balances, with who uploaded and who approved each one. It refreshes itself every 30 seconds while open.
4. **Invitations.** The owner creates a one-time code or link (Team page). Only a hash is stored. Codes expire, can be revoked, and are
   rate-limited per user. Team size is capped at 4 (owner + 3) in `max_team_size()`.
5. **Optional guest mode.** `GUEST_MODE=true` explicitly enables anonymous Supabase sessions; it is disabled by default.
   Opening the website grants **no** access to any business: you must create one or redeem an invitation.
   Leave `GUEST_MODE` unset or set it to `false` to use `/login` and `/signup`.
6. **Self-hosted free OCR.** Tesseract.js and PDF.js are npm dependencies; their engine files are copied to `public/ocr` on install/build.
   No OpenAI key, paid API or public CDN is used at runtime.

## One-time setup (required)
1. Run the new migration after 0001-0004: `supabase/migrations/0005_shared_team_guest_access.sql` (additive; nothing is dropped).
   It also fixes two problems that would otherwise break guest users: `profiles.email` was NOT NULL, and `save_expense` assumed every member has an email.
2. Supabase Dashboard > Authentication > Sign In / Providers > turn on **Allow anonymous sign-ins**.
   Strongly recommended: enable CAPTCHA protection for anonymous sign-ins to limit abuse.
3. Keep `GUEST_MODE=false` (or unset) in Vercel for normal sign-in. Enable `GUEST_MODE=true` only if anonymous access is an intentional product decision. Keep service-role keys server-side only.
4. First run: the owner opens the app, enters their name and business name. Partners open the invitation link.

## Security model
- Row Level Security stays ON everywhere. Guest users are normal `authenticated` users with their own id.
- Membership is created only by `create_business` (you become owner) or `accept_invite` (valid code). Nothing else inserts members.
- Approval and rejection go through `approve_intake` / `reject_intake` (security definer). A database trigger blocks clients from setting
  `approved`, `reviewed_by` or `approved_expense_id` directly, or creating an upload that is already approved.
- Approval is one atomic transaction (expense, cost split, payment, journal, receipt, intake status). Duplicate transaction IDs or the same
  screenshot file are rejected by unique indexes and leave nothing half-written.
- `audit_logs` (immutable, readable by members of that business only) records uploads, reading results, edits, approvals, rejections and member joins.
- Screenshots live in the private `screenshots` bucket under `<business_id>/...`; storage policies check membership of that folder's business.

## Known limitations (be aware)
- **Guest sessions are per browser.** Clearing browser data or switching device loses that identity. Use Team > "Keep access" to link an
  email, or ask the owner for a new invitation. Linking an email uses Supabase's identity-linking and needs working auth email (SMTP); this path
  has not been exercised against a live Supabase project.
- The dashboard shows one business per user (the first membership), as before.
- OCR accuracy depends on the screenshot. The engine often drops the rupee symbol, so the amount is found by its large size; a **Low** badge means
  compare with the image. Screenshots in other languages, cropped images and photos at an angle read poorly. PDFs: first 3 pages.
- Times in screenshots are assumed to be India time (+05:30). Numeric dates are read day/month.
- A screenshot is evidence, not proof the money moved. Records keep `evidence_level = screenshot_unverified`.
- Removing a member, ownership transfer and an email-based invite are not built yet.
- Tested with synthetic screenshots and a local PostgreSQL, not with a live Supabase project, real bank/UPI screenshots, or real phones/browsers.

## Adding a stronger AI reader later
Implement `ExtractionProvider` (`lib/ocr/types.ts`) so `extract(file, ctx)` returns an `ExtractedPayment`, register it in `lib/ocr/index.ts`, and
set `NEXT_PUBLIC_EXTRACTION_PROVIDER`. Upload, review, approval and database code do not change. Keep any API key on the server (call it from a route handler).

## Tests
- `npm test` unit tests (parser on real OCR output, review rules, existing logic).
- `npm run test:ocr` runs the real Tesseract engine on `tests/fixtures/*.png` (synthetic, made by `tests/fixtures/make_fixtures.py`).
- Database: apply migrations 0001-0005 to a scratch Postgres with Supabase-style `auth`/`storage` stubs, then
  `psql -v ON_ERROR_STOP=1 -f tests/db_team_access.sql` (72 checks: guest users, invites, isolation between businesses, approval, duplicates, audit trail).
  The original `tests/db_smoke.sql` still behaves identically.
