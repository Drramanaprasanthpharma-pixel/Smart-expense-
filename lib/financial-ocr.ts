import { parsePaymentText } from "./ocr/parse";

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
  const parsed = parsePaymentText(text);
  const amountCandidates = parsed.amountCandidates ?? (parsed.amount === undefined ? [] : [parsed.amount]);
  const normalized = text.replace(/\r/g, "\n");
  const dateCandidates = [...normalized.matchAll(/\b(?:\d{1,2}[/-]\d{1,2}[/-](?:\d{2}|\d{4})|\d{4}-\d{2}-\d{2}|\d{1,2}\s+[A-Za-z]{3,9}\.?[,]?\s+\d{4})\b/g)].map(match => match[0]);
  const upiIds = [...normalized.matchAll(/\b[A-Z0-9._-]{2,}@[A-Z]{2,}\b/gi)].map(match => match[0]);
  return {
    amount_candidates: amountCandidates.map(String).slice(0, 12),
    date_candidates: [...new Set(dateCandidates)].slice(0, 10),
    reference_candidates: parsed.referenceId ? [parsed.referenceId] : [],
    upi_ids: [...new Set(upiIds)].slice(0, 10),
    receiver_upi_id: parsed.upiId ?? null,
    payer_upi_id: parsed.payerUpiId ?? null,
    receiver_name: parsed.paidTo ?? null,
    payer_name: parsed.paidBy ?? null,
    transaction_status: parsed.status ?? null,
    payment_app: parsed.source,
    currency_detected: /₹|\bINR\b|\bRs\.?\s*\d/i.test(text) ? "INR" : "unknown",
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
  return {
    engine: "tesseract.js",
    language: "eng",
    extracted_at: new Date().toISOString(),
    text: text.slice(0, 12000),
    ...parsed,
    field_confidence: confidence,
    review_required: true,
    notes,
  };
}
