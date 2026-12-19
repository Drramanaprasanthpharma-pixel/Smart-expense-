# Payment scanner

Mobile-friendly UPI payment tracker with on-device OCR (GPay, PhonePe, Paytm, any UPI app). Scan a screenshot, confirm the details, save. Partners share one room, see who paid what and who owes whom. Installable on iPhone and Android.

Plain static site: no build step.

## How it works

- Sign in (email + password), then create a room or join one with an invite code.
- Room = a row in `businesses`; members = `business_members`; payments = `scanner_entries`; screenshots = private `screenshots` bucket. All on one Supabase project.
- Settlement: every member shares the total equally; a payment counts for the sender named on the screenshot.
- Offline: saves wait on the phone and upload when the signal returns. Duplicate Transaction IDs are blocked.

## Setup

1. Supabase -> SQL Editor: run the files in `supabase/migrations/` in order (0001 ... 0007). They are already applied on the live project.
2. `config.js`: Supabase Project URL + publishable key (never the secret key).
3. Deploy the repo root as a static site (Vercel uses `vercel.json`, no framework).
4. Supabase -> Authentication -> URL Configuration: set Site URL to the deployed address.

## Files

`index.html`, `app.js` (screens, OCR), `ocr-refine.js` (readable OCR safety layer: rupee-sign misreads, UPI ID voting, names, dates) · `cloud-store.js` (sync) · `local-store.js` (phone-only fallback) · `config.js` · `service-worker.js`, `manifest.webmanifest`, `icons/` · `tess/`, `lang/` (OCR) · `vendor/` (Supabase client) · `supabase/migrations/` (database).
