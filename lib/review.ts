import type { ExtractedPayment, Field } from "./ocr/types";

export interface Member { member_id: string; user_id: string; display_name: string; role: string }
export interface SplitRow { member_id: string; percent: number }

/** Rows saved by the earlier version only had candidate lists. Show them as low-confidence suggestions. */
export function normalizeExtracted(data: unknown): ExtractedPayment | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.schema === 2) return d as unknown as ExtractedPayment;
  const first = (k: string) => (Array.isArray(d[k]) && (d[k] as string[]).length ? (d[k] as string[])[0] : undefined);
  const low = (v?: string): Field | undefined => (v ? { value: v, confidence: "low" } : undefined);
  const date = first("date_candidates");
  let paid = date;
  const m = date?.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (m) paid = `${m[3].length === 2 ? "20" + m[3] : m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return {
    schema: 2, engine: String(d.engine ?? "tesseract.js"), extracted_at: String(d.extracted_at ?? ""), readable: Boolean(d.text) || !d.error,
    text: typeof d.text === "string" ? d.text : "", source: "unknown", document_type: "upi",
    amount: low(first("amount_candidates")), payee_upi_id: low(first("upi_ids")), transaction_id: low(first("reference_candidates")),
    paid_at: low(paid), notes: Array.isArray(d.notes) ? (d.notes as string[]) : [],
    ...(typeof d.error === "string" ? { error: d.error } : {}),
  };
}

/** Equal split rounded to 2 decimals; the last partner absorbs the rounding so the total is exactly 100. */
export function equalSplit(ids: string[]): SplitRow[] {
  if (!ids.length) return [];
  const each = Math.floor((10000 / ids.length)) / 100;
  const rows = ids.map(id => ({ member_id: id, percent: each }));
  const used = each * (ids.length - 1);
  rows[rows.length - 1].percent = Math.round((100 - used) * 100) / 100;
  return rows;
}

/** Use the current ownership percentages when they exist and cover active partners; otherwise split equally. */
export function defaultSplit(activeIds: string[], ownership: { member_id: string; percent: number | string }[]): SplitRow[] {
  const mine = ownership.filter(o => activeIds.includes(o.member_id)).map(o => ({ member_id: o.member_id, percent: Number(o.percent) }));
  const total = Math.round(mine.reduce((s, r) => s + r.percent, 0) * 100) / 100;
  if (mine.length && total === 100) return activeIds.map(id => mine.find(r => r.member_id === id) ?? { member_id: id, percent: 0 });
  return equalSplit(activeIds);
}

export interface ApprovalInput {
  amount: string; payeeName: string; payeeUpi: string; payerUpi: string; transactionId: string;
  date: string; time: string; status: string; paymentApp: string;
  description: string; notes: string; payerMemberId: string; split: SplitRow[];
  source: string;
}

const UPI = /^[a-z0-9][a-z0-9._-]{1,}@[a-z][a-z0-9]{1,20}$/i;

/** Returns an error message for the person, or the JSON the database function expects. */
export function buildApprovalPayload(i: ApprovalInput, today = new Date()): { error: string } | { payload: Record<string, unknown> } {
  const amount = i.amount.replace(/[,\s₹]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0) return { error: "Enter the amount as a number, for example 5000 or 1250.50." };
  if (Number(amount) > 99_999_999) return { error: "That amount looks too large. Check the digits." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.date)) return { error: "Enter the payment date." };
  const dt = new Date(`${i.date}T00:00:00Z`);
  if (Number.isNaN(dt.getTime()) || dt.toISOString().slice(0, 10) !== i.date) return { error: "That payment date is not a real date." };
  if (dt.getTime() > today.getTime() + 36 * 3600 * 1000) return { error: "The payment date is in the future. Check the date." };
  if (i.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(i.time)) return { error: "Enter the time as HH:MM, for example 15:45." };
  if (i.status !== "success") return { error: "Only a successful payment can be recorded. If the screenshot shows the payment succeeded, set Status to Successful." };
  if (i.payeeUpi && !UPI.test(i.payeeUpi.trim())) return { error: "The receiver UPI ID does not look right (for example name@okaxis)." };
  if (i.payerUpi && !UPI.test(i.payerUpi.trim())) return { error: "The payer UPI ID does not look right (for example name@oksbi)." };
  if (!i.description.trim()) return { error: "Add a short description of what this payment was for." };
  if (!i.payerMemberId) return { error: "Choose who paid." };
  const rows = i.split.filter(r => r.percent > 0);
  const total = Math.round(i.split.reduce((s, r) => s + (Number.isFinite(r.percent) ? r.percent : 0), 0) * 10000) / 10000;
  if (i.split.some(r => !Number.isFinite(r.percent) || r.percent < 0)) return { error: "Cost split percentages must be numbers of 0 or more." };
  if (total !== 100) return { error: `The cost split adds up to ${total}%. It must be exactly 100%.` };
  return {
    payload: {
      description: i.description.trim().slice(0, 200), amount: Number(amount), expense_date: i.date, notes: i.notes.trim().slice(0, 500) || null,
      payer_member_id: i.payerMemberId,
      allocations: rows.map(r => ({ member_id: r.member_id, percent: r.percent })),
      transaction: {
        source: i.source || "unknown", status: "success", reference_id: i.transactionId.trim() || null,
        occurred_at: i.time ? `${i.date}T${i.time}:00+05:30` : null, // screenshots show India time
        payee_name: i.payeeName.trim() || null, upi_id: i.payeeUpi.trim().toLowerCase() || null,
        payer_upi_id: i.payerUpi.trim().toLowerCase() || null, payment_app: i.paymentApp.trim() || null,
      },
    },
  };
}

/** Translate database errors into plain language. */
export function friendlyDbError(message: string): string {
  if (/transactions_ref_uniq/.test(message)) return "A payment with this transaction ID is already recorded for this business, so it was not added again.";
  if (/transactions_shot_uniq|expense_intake_file_uniq/.test(message)) return "This exact screenshot has already been recorded for this business.";
  if (/already (approved|rejected)/i.test(message)) return message.replace(/^.*(This upload was already \w+).*$/s, "$1") + " by a team member.";
  if (/upload not found/.test(message)) return "That upload could not be found.";
  if (/Only a successful payment/.test(message)) return "Only a successful payment can be recorded. Set Status to Successful if the screenshot shows success.";
  if (/short description/.test(message)) return "Add a short description of what this payment was for.";
  if (/allocations/.test(message)) return "The cost split is not valid. Percentages must total 100% and belong to active partners.";
  if (/not a member|row-level security/i.test(message)) return "You do not have access to this business.";
  return "Something went wrong while saving. Nothing was recorded. Please try again.";
}
