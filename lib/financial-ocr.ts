export interface FinancialOcrResult {
  engine: "tesseract.js";
  language: "eng";
  extracted_at: string;
  text: string;
  amount_candidates: string[];
  date_candidates: string[];
  reference_candidates: string[];
  upi_ids: string[];
  receiver_upi_id: string | null;
  payer_upi_id: string | null;
  receiver_name: string | null;
  payer_name: string | null;
  transaction_status: "success" | "pending" | "failed" | null;
  payment_app: "gpay" | "phonepe" | "paytm" | "whatsapp" | "bank" | "unknown";
  currency_detected: "INR" | "unknown";
  field_confidence: Record<string, number>;
  review_required: true;
  notes: string[];
}

export function parseFinancialText(text: string): Omit<FinancialOcrResult, "engine" | "language" | "extracted_at" | "text" | "review_required" | "notes" | "field_confidence"> {
  const normalized = text.replace(/\r/g, "\n");
  const amountMatches = [...normalized.matchAll(/(?:₹|Rs\.?|INR)\s*([0-9][0-9,]*(?:\.\d{1,2})?)|\b([0-9][0-9,]*\.\d{2})\b/g)]
    .map(m => (m[1] || m[2] || "").replace(/,/g, "")).filter(Boolean);
  const dateMatches = [...normalized.matchAll(/\b(?:\d{1,2}[/-]\d{1,2}[/-](?:\d{2}|\d{4})|\d{4}-\d{2}-\d{2}|\d{1,2}\s+[A-Za-z]{3,9}\.?[,]?\s+\d{4})\b/g)].map(m => m[0]);
  const referenceMatches = [...normalized.matchAll(/\b(?:UTR|RRN|UPI\s*REF(?:ERENCE)?|TXN\s*ID|TRANSACTION\s*ID|REF(?:ERENCE)?\s*NO\.?|UPI\s*(?:TRANSACTION\s*)?ID)[\s:#-]*([A-Z0-9-]{6,30})\b/gi)].map(m => m[1]);
  const upiMatches = [...normalized.matchAll(/\b[A-Z0-9._-]{2,}@[A-Z]{2,}\b/gi)].map(m => m[0]);
  const receiverLine = normalized.match(/(?:paid\s+to|payment\s+to|sent\s+to|receiver|beneficiary|credited\s+to)[^\n]*/i)?.[0] ?? "";
  const payerLine = normalized.match(/(?:paid\s+by|debited\s+from|payer)[^\n]*/i)?.[0] ?? "";
  const receiver = receiverLine.match(/(?:paid\s+to|payment\s+to|sent\s+to|receiver|beneficiary|credited\s+to)\s*[:\-]?\s*([^\n@]{2,70})/i);
  const payer = payerLine.match(/(?:paid\s+by|debited\s+from|payer)\s*[:\-]?\s*([^\n@]{2,70})/i);
  const labeledUpi = (line: string) => line.match(/\b[A-Z0-9._-]{2,}@[A-Z]{2,}\b/i)?.[0] ?? null;
  const receiverUpi = labeledUpi(receiverLine);
  const payerUpi = labeledUpi(payerLine);
  const status = /\b(failed|declined|unsuccessful)\b/i.test(normalized) ? "failed" :
    /\b(pending|processing)\b/i.test(normalized) ? "pending" :
    /\b(successful|success|completed|paid)\b/i.test(normalized) ? "success" : null;
  const lower = normalized.toLowerCase();
  const payment_app = /google\s?pay|g\s?pay/.test(lower) ? "gpay" :
    /phonepe/.test(lower) ? "phonepe" : /paytm/.test(lower) ? "paytm" :
    /whatsapp/.test(lower) ? "whatsapp" : /bank|neft|imps|rtgs/.test(lower) ? "bank" : "unknown";
  return {
    amount_candidates: [...new Set(amountMatches)].slice(0, 12),
    date_candidates: [...new Set(dateMatches)].slice(0, 10),
    reference_candidates: [...new Set(referenceMatches)].slice(0, 10),
    upi_ids: [...new Set(upiMatches)].slice(0, 10),
    receiver_upi_id: receiverUpi,
    payer_upi_id: payerUpi,
    receiver_name: receiver?.[1]?.trim() ?? null,
    payer_name: payer?.[1]?.trim() ?? null,
    transaction_status: status,
    payment_app,
    currency_detected: /₹|\bINR\b|\bRs\.?\s*\d/i.test(normalized) ? "INR" : "unknown",
  };
}

export function buildFinancialOcrResult(text: string): FinancialOcrResult {
  const parsed = parseFinancialText(text);
  const confidence: Record<string, number> = {};
  if (parsed.amount_candidates.length === 1) confidence.amount = 0.85;
  if (parsed.date_candidates.length === 1) confidence.date = 0.75;
  if (parsed.reference_candidates.length === 1) confidence.reference = 0.9;
  if (parsed.receiver_upi_id) confidence.receiver_upi_id = 0.9;
  if (parsed.receiver_name) confidence.receiver_name = 0.65;
  if (parsed.transaction_status) confidence.transaction_status = 0.75;
  const notes: string[] = [];
  if (parsed.amount_candidates.length !== 1) notes.push("Amount is missing or multiple amounts were found. Confirm the correct amount.");
  if (parsed.date_candidates.length !== 1) notes.push("Date is missing or multiple dates were found. Confirm the transaction date.");
  if (!parsed.reference_candidates.length) notes.push("No clear transaction reference was detected.");
  if (!parsed.receiver_name) notes.push("Receiver name was not detected.");
  if (!text.trim()) notes.push("No readable text was detected. Check the image quality or enter the details manually.");
  return { engine: "tesseract.js", language: "eng", extracted_at: new Date().toISOString(),
    text: text.slice(0, 12000), ...parsed, field_confidence: confidence, review_required: true, notes };
}
