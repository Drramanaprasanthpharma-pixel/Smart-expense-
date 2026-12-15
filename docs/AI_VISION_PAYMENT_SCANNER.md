# AI vision payment scanner

## What it reads
The scanner accepts JPG, PNG, WEBP and PDF payment proofs (10 MB maximum). It runs local Tesseract OCR for an independent text pass, then sends the original image/PDF plus OCR text to an authenticated server endpoint using an AI vision model. The structured extraction includes amount, status, UTR/reference, date/time, payer/payee names, UPI identifiers, bank/payment app, purpose, per-field confidence and missing-field warnings.

## Configuration
Set server-only `OPENAI_API_KEY` in the Vercel project environment. Optional `OPENAI_FINANCIAL_OCR_MODEL` defaults to `gpt-4.1-mini`. This provider is usage-billed. No API key is exposed to client code. If the key is missing or the AI service is unavailable, the local OCR result is retained and the user is told AI extraction was unavailable.

## Safety
- AI output is a suggested transcription, not proof that a bank transfer settled.
- Every result remains `screenshot_unverified` and requires uploader review.
- Conflicting or absent status remains unclear; do not infer success.
- Never auto-post based only on an AI confidence score or a screenshot's SUCCESS label.
- UTR and screenshot duplicate checks remain separate, and database uniqueness is still required for concurrency safety.
