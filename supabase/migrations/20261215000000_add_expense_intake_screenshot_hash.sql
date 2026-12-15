-- Persist the duplicate-screenshot fingerprint used by the payment proof uploader.
ALTER TABLE public.expense_intake
  ADD COLUMN IF NOT EXISTS screenshot_sha256 text;

CREATE INDEX IF NOT EXISTS expense_intake_business_screenshot_sha256_idx
  ON public.expense_intake (business_id, screenshot_sha256)
  WHERE screenshot_sha256 IS NOT NULL;
