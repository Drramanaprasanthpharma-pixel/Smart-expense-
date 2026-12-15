# AI financial intake v1

This branch adds a first-stage document intake workflow to Smart Business Finance.

## Supported evidence
- UPI payment screenshots
- Bank transfer screenshots
- Bills and invoices
- Cash payment receipts

## Workflow
1. A signed-in business member uploads a JPG, PNG, WEBP or PDF (10 MB max).
2. The file is stored in the existing private `screenshots` bucket under the business ID.
3. An `expense_intake` row is created with status `pending_ai_review`.
4. Extracted details are intended to populate `extracted_data`; a human reviewer checks the amount, date, purpose, payee and evidence.
5. Partner allocation is custom and must be reviewed; no expense is posted automatically.

## Important implementation boundary
This commit provides secure upload and review-queue persistence. It does **not** claim OCR/LLM extraction is active: an AI provider, credentials, extraction worker and approval UI still need to be configured/implemented. Until then, uploads remain pending review and do not affect posted financial totals.

## Database rollout
The additive migration `0004_expense_intake.sql` is included but is not applied to production. Apply it to a disposable Supabase development branch first, verify RLS and Storage policies, then schedule production rollout with a backup.

## User choices
- Partner expense allocation: `custom`
- AI approval: `review` (human confirmation required)
