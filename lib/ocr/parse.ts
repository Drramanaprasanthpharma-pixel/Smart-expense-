/**
 * Parses raw OCR text from UPI payment screenshots.
 * A parsed screenshot is evidence only. It is NOT proof the payment happened,
 * so every result is tagged "screenshot_unverified" and must be reviewed by a human.
 */
export interface ParsedPayment {
  amount?: number;
  status?: "success" | "failed" | "pending";
  source: "gpay" | "phonepe" | "paytm" | "whatsapp" | "unknown";
  referenceId?: string;
  upiId?: string;
  paidTo?: string;
  paidBy?: string;
  paidAt?: string; // local IST, ISO without offset
  purpose?: string;
  evidence: "screenshot_unverified";
  missing: string[];
}

const MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];

function parseDate(t: string): string | undefined {
  const m = t.match(/(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})(?:[,\s]+(?:at\s+)?(\d{1,2}):(\d{2})\s*([ap]m)?)?/i);
  if (!m) return undefined;
  const mon = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
  if (mon < 0) return undefined;
  let h = m[4] ? parseInt(m[4], 10) : 0;
  const mi = m[5] ? parseInt(m[5], 10) : 0;
  const ap = m[6]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${m[3]}-${p(mon + 1)}-${p(parseInt(m[1], 10))}T${p(h)}:${p(mi)}:00`;
}

export function parsePaymentText(raw: string): ParsedPayment {
  const text = raw.replace(/\r/g, "");
  const lower = text.toLowerCase();
  const source: ParsedPayment["source"] =
    /google\s?pay|g\s?pay/.test(lower) ? "gpay" : /phonepe/.test(lower) ? "phonepe" :
    /paytm/.test(lower) ? "paytm" : /whatsapp/.test(lower) ? "whatsapp" : "unknown";

  const amt = text.match(/(?:₹|Rs\.?|INR)\s*([\d,]+(?:\.\d{1,2})?)/i);
  const ref = text.match(/(?:UPI\s*(?:transaction\s*)?(?:ID|Ref(?:erence)?(?:\s*(?:No|ID)\.?)?)|UTR|Transaction\s*ID|Ref(?:erence)?\s*(?:ID|No\.?))\s*[:\-]?\s*([A-Z0-9]{10,})/i);
  const upi = text.match(/\b[\w.\-]{2,}@[a-z]{2,}\b/i);
  const to = text.match(/(?:Paid to|Payment to|To)\s*:?\s*([^\n@]{2,60})/i);
  const by = text.match(/(?:Paid by|Debited from|From)\s*:?\s*([^\n@]{2,60})/i);
  const note = text.match(/(?:Note|Message|Remarks?|Purpose)\s*:?\s*([^\n]{2,100})/i);
  const status: ParsedPayment["status"] | undefined =
    /\b(failed|declined|unsuccessful)\b/i.test(text) ? "failed" :
    /\b(pending|processing)\b/i.test(text) ? "pending" :
    /\b(completed|successful|success|paid)\b/i.test(text) ? "success" : undefined;

  const out: ParsedPayment = {
    amount: amt ? parseFloat(amt[1].replace(/,/g, "")) : undefined,
    status,
    source,
    referenceId: ref?.[1],
    upiId: upi?.[0],
    paidTo: to?.[1].trim(),
    paidBy: by?.[1].trim(),
    paidAt: parseDate(text),
    purpose: note?.[1].trim(),
    evidence: "screenshot_unverified",
    missing: [],
  };
  for (const k of ["amount", "referenceId", "paidAt", "paidTo", "purpose"] as const) {
    if (out[k] === undefined) out.missing.push(k);
  }
  return out;
}
