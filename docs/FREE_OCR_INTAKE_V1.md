# Free OCR intake v1

## Processing model
- Tesseract.js runs in the user's browser; no OpenAI API key or paid OCR API is required.
- PDF.js renders up to the first three pages of a PDF locally in the browser; Tesseract reads the rendered pages.
- OCR output is parsed into candidate amounts, dates, UPI IDs and transaction references.
- Candidate values are suggestions only. They are not treated as verified transaction facts.
- The original evidence remains in the existing private Supabase Storage bucket.
- Extracted text and candidate fields are saved to `expense_intake.extracted_data`.
- Every item is marked `needs_user_review`; no OCR result creates an expense or changes partner balances.

## Privacy and limitations
- OCR runs on the user's device. The image/PDF is not sent to an AI inference API by this feature.
- Tesseract.js, its WebAssembly core and English language data are loaded from public CDNs at runtime; an internet connection is needed for the first scan.
- The current OCR language is English. Regional-language receipts and low-quality screenshots may have poor results.
- PDFs: only the first three pages are scanned in this version.
- The parser extracts candidate values only. It does not infer payer/payee, purpose, expense category, payment direction or partner splits.
- OCR is not a fraud detector and cannot prove that a payment succeeded.
- Users must verify details against the original screenshot/receipt before any future posting workflow.

## No paid OpenAI dependency
No OpenAI API key, API credits, server-side AI provider, or new npm dependency is required for this initial OCR path.
