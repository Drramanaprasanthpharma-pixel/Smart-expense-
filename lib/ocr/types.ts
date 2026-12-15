/**
 * Types for automatic payment-proof extraction.
 *
 * Any extraction provider (free in-browser OCR today; a paid AI service later) must return an
 * `ExtractedPayment`. Nothing else in the app depends on how the values were obtained, so a new
 * provider can be added without touching the upload, review or approval code.
 */
export type Confidence = "high" | "medium" | "low";

/** One detected value. A field that is absent from `ExtractedPayment` means "Not detected". */
export interface Field {
  value: string;
  confidence: Confidence;
  /** Other plausible values the user can pick instead (e.g. two amounts on a receipt). */
  alternatives?: string[];
}

/** One line of text read from the document, with the OCR engine's own confidence (0-100). */
export interface OcrLine {
  text: string;
  confidence: number;
  /** Height of the line in pixels. Big text (the amount) is the strongest amount signal. */
  height?: number;
}

export type PaymentStatus = "success" | "pending" | "failed";
export type DocumentType = "upi" | "bank_transfer" | "invoice" | "cash_receipt";
export type TransactionSource = "gpay" | "phonepe" | "paytm" | "whatsapp" | "bank" | "cash" | "unknown";

export interface ExtractedPayment {
  schema: 2;
  engine: string;
  extracted_at: string;
  /** False when the image produced no usable text (blurred, blank, wrong file). */
  readable: boolean;
  /** Raw text, capped, kept so a reviewer can see what the engine saw. */
  text: string;
  amount?: Field;
  payee_name?: Field;
  payee_upi_id?: Field;
  payer_upi_id?: Field;
  transaction_id?: Field;
  /** "YYYY-MM-DDTHH:mm" (India time) or "YYYY-MM-DD" when no time was visible. */
  paid_at?: Field;
  /** value is one of PaymentStatus */
  status?: Field;
  payment_app?: Field;
  source: TransactionSource;
  document_type: DocumentType;
  /** Plain-language warnings shown on the review screen. */
  notes: string[];
  /** Set when the engine itself failed (library did not load, file unreadable...). */
  error?: string;
}

export interface ExtractionContext {
  mimeType: string;
  onProgress?: (message: string) => void;
}

export interface ExtractionProvider {
  id: string;
  label: string;
  extract(file: File | Blob, ctx: ExtractionContext): Promise<ExtractedPayment>;
}

/** The fields a person reviews, in the order shown on screen. */
export const REVIEW_FIELDS = [
  "amount",
  "payee_name",
  "payee_upi_id",
  "payer_upi_id",
  "transaction_id",
  "paid_at",
  "status",
  "payment_app",
] as const;
export type ReviewFieldKey = (typeof REVIEW_FIELDS)[number];
