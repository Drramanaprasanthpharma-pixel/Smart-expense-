export interface FinancialOcrResult {
  engine: "tesseract.js";
  language: "eng";
  extracted_at: string;
  text: string;
  amount_candidates: string[];
  date_candidates: string[];
  reference_candidates: string[];
  upi_ids: string[];
  currency_detected: "INR" | "unknown";
  review_required: true;
  notes: string[];
}

export function parseFinancialText(text: string): Omit<FinancialOcrResult, "engine" | "language" | "extracted_at" | "text" | "review_required" | "notes"> {
  const normalized = text.replace(/\r/g, "\n");
  const amountMatches = [...normalized.matchAll(/(?:₹|Rs\.?|INR)\s*([0-9][0-9,]*(?:\.\d{1,2})?)|\b([0-9][0-9,]*\.\d{2})\b/g)]
    .map(m => (m[1] || m[2] || "").replace(/,/g, ""))
    .filter(Boolean);
  const dateMatches = [...normalized.matchAll(/\b(?:\d{1,2}[/-]\d{1,2}[/-](?:\d{2}|\d{4})|\d{4}-\d{2}-\d{2})\b/g)].map(m => m[0]);
  const referenceMatches = [...normalized.matchAll(/\b(?:UTR|RRN|UPI\s*REF(?:ERENCE)?|TXN\s*ID|TRANSACTION\s*ID|REF(?:ERENCE)?\s*NO\.?)[\s:#-]*([A-Z0-9-]{6,30})\b/gi)].map(m => m[1]);
  const upiMatches = [...normalized.matchAll(/\b[A-Z0-9._-]{2,}@[A-Z]{2,}\b/gi)].map(m => m[0]);
  return {
    amount_candidates: [...new Set(amountMatches)].slice(0, 12),
    date_candidates: [...new Set(dateMatches)].slice(0, 10),
    reference_candidates: [...new Set(referenceMatches)].slice(0, 10),
    upi_ids: [...new Set(upiMatches)].slice(0, 10),
    currency_detected: /₹|\bINR\b|\bRs\.?\s*\d/i.test(normalized) ? "INR" : "unknown",
  };
}

export function buildFinancialOcrResult(text: string): FinancialOcrResult {
  const parsed = parseFinancialText(text);
  const notes: string[] = [];
  if (parsed.amount_candidates.length !== 1) notes.push("Amount is missing or multiple amounts were found. Confirm the correct amount.");
  if (parsed.date_candidates.length !== 1) notes.push("Date is missing or multiple dates were found. Confirm the transaction date.");
  if (!parsed.reference_candidates.length) notes.push("No clear transaction reference was detected.");
  if (!text.trim()) notes.push("No readable text was detected. Check the image quality or enter the details manually.");
  return {
    engine: "tesseract.js",
    language: "eng",
    extracted_at: new Date().toISOString(),
    text: text.slice(0, 12000),
    ...parsed,
    review_required: true,
    notes,
  };
}
