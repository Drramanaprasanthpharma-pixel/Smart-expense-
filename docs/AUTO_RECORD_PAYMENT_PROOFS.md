# Automatic recording of payment proofs (no owner approval)

## How it works now
1. Any active business member uploads a payment screenshot or PDF.
2. The browser reads it (free Tesseract.js / PDF.js) and stores the parsed fields **and the OCR confidence** with the upload.
3. The database function `process_payment_proof` decides, from the stored result and the business policy:
   * **Reliable** -> the expense, transaction, payment, cost split and journal entry are created in one atomic step, under the
     **uploader's** name (`resolution = auto_recorded`). No owner or second person is involved.
   * **Anything uncertain** -> the upload stays in the review queue with plain-language reasons. Nothing is counted.
4. In the queue the uploader (or any active member, as before) corrects the fields and confirms (`resolution = manually_confirmed`).

## What counts as reliable (all must hold)
| Check | Sent to review when |
|---|---|
| Amount | missing, more than one candidate, or outside 0 - 99,999,999 |
| Status | not explicitly "successful/completed" (the word "Paid" in "Paid to" is not evidence), or pending / failed / conflicting |
| Date | missing, more than 1 day in the future, or older than 90 days |
| Transaction ID / UTR | missing (configurable), or already recorded / already uploaded (case and spaces ignored) |
| Screenshot | the exact file (SHA-256) is already recorded or already uploaded earlier |
| OCR confidence | amount, date, status or reference read below the threshold (default 80%) |
| Other | OCR failed, confidence unavailable, automatic recording switched off, or posting failed (everything is rolled back) |

Policy per business (defaults apply if no row): owner-only RPC
`select set_intake_policy('<business_id>', true, 80, true);` (enabled, min confidence 50-100, require reference).
This is a governance setting, not a payment approval step.

## Duplicate protection (layers)
* SHA-256 of the file: checked at upload and by `transactions_shot_uniq`.
* Transaction reference: `transactions_ref_uniq` plus `transactions_ref_norm_uniq` (case/space-insensitive).
* One expense per transaction: `expenses_transaction_uniq`.
* The intake row is locked while processing, so retries, double clicks and parallel requests record once.
  The later of two identical uploads is flagged against the earlier one (`duplicate_of`).

## Dashboard totals (view `business_financial_summary`, all records, not the latest 20)
* Recorded expenses = sum of all expenses.
* Successful payments = sum of transactions with status `success`.
* Outgoing payments = transactions with status `success` or `pending`.
* Pending reviews = uploads awaiting correction (never counted as money).
Each amount is counted once per card. The dashboard refreshes right after an upload and on realtime changes.

## Audit trail (written only by the database; clients cannot insert or edit it)
`expense_intake_audit`: `uploaded`, `ocr_saved` (extracted fields + confidence), `auto_recorded` or `review_required` (with the decision and
policy), `approved` (who confirmed, which fields were corrected), `rejected` (reason). Columns on `expense_intake`: `resolution`,
`reviewed_by`, `reviewed_at`, `corrected_fields`, `review_reasons`, `auto_decision`, `duplicate_of`. Transaction time: `transactions.created_at`.

## Deploy order (important)
1. Run `supabase/migrations/20261216000000_auto_record_payment_proofs.sql` in Supabase (re-runnable; additive; nothing deleted).
2. Then deploy the application. Deploying first breaks the dashboard (the new totals view would not exist yet).

## Bugs found on main and fixed here
* `approve_expense_intake` raised a SQL error on every call (aggregate over a window function): no upload could ever be confirmed.
* Date validation regex in `finance-actions.ts` could never match a real date.
* The equal cost split (100/3 repeated) failed the "must total 100%" check with 3 partners.
* Any member could forge audit rows or insert an upload already marked approved.
* Dashboard totals were summed from only the latest 20 rows.
* Parser: "Total Amount..." was read as a payee; "failed ... successfully" was not treated as a status conflict.

## Limitations
* OCR runs in the browser. The stored result is asserted by the uploader's browser; the same person could already record any expense
  manually, so this adds no new privilege, and everything is audited. The server cannot re-read the image.
* Real OCR often drops the rupee symbol. `parsePaymentText` needs a currency marker (₹, Rs, INR, or `*`) next to the amount, so some
  UPI screenshots will find no amount and go to review. That is the safe outcome, but it lowers the automatic-recording rate.
* Screenshots stay evidence, not proof the money moved (`evidence_level = screenshot_unverified`).
* Auto-recorded uploads keep their screenshot. Manual confirmation still deletes it afterwards, as before.
* A recorded expense cannot be edited (financial rows are immutable); a correction needs a reversal entry, which has no screen yet.
* Time is assumed to be India time (+05:30).

## Tests
`npm test` (56 unit tests). `tests/db_auto_record.sql` (79 checks) and `tests/db_auto_record_concurrency.sh` (10 checks, real parallel
sessions) run on a scratch Postgres with Supabase-style auth/storage stubs after applying all migrations in alphabetical order.
