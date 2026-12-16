/**
 * Parses raw OCR text from UPI payment screenshots.
 * A parsed screenshot is evidence only. It is NOT proof the payment happened,
 * so every result is tagged "screenshot_unverified" and must be reviewed by a human.
 */
export interface ParsedPayment {
  amount?: number;
  amountCandidates?: number[];
  status?: "success" | "failed" | "pending";
  source: "gpay" | "phonepe" | "paytm" | "whatsapp" | "bank" | "unknown";
  referenceId?: string;
  upiId?: string;
  payerUpiId?: string;
  paidTo?: string;
  paidBy?: string;
  paidAt?: string; // local IST, ISO without offset
  bankOrApp?: string;
  purpose?: string;
  evidence: "screenshot_unverified";
  missing: string[];
}

const MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];

function parseDate(t: string): string | undefined {
  const named = t.match(/(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})(?:[,\s]+(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?)?/i);
  const numeric = t.match(/(?:on\s+)?(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})\b(?:[,\s]+(?:at\s+)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]m)?)?/i);
  const iso = t.match(/(\d{4})-(\d{2})-(\d{2})(?:[,\sT]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  let year: number, month: number, day: number, hour = 0, minute = 0, second = 0, meridiem: string | undefined;

  if (named) {
    year = Number(named[3]);
    month = MONTHS.indexOf(named[2].slice(0, 3).toLowerCase()) + 1;
    day = Number(named[1]);
    hour = Number(named[4] || 0);
    minute = Number(named[5] || 0);
    second = Number(named[6] || 0);
    meridiem = named[7]?.toLowerCase();
  } else if (numeric) {
    year = Number(numeric[3].length === 2 ? `20${numeric[3]}` : numeric[3]);
    month = Number(numeric[2]);
    day = Number(numeric[1]);
    hour = Number(numeric[4] || 0);
    minute = Number(numeric[5] || 0);
    second = Number(numeric[6] || 0);
    meridiem = numeric[7]?.toLowerCase();
  } else if (iso) {
    year = Number(iso[1]);
    month = Number(iso[2]);
    day = Number(iso[3]);
    hour = Number(iso[4] || 0);
    minute = Number(iso[5] || 0);
    second = Number(iso[6] || 0);
  } else {
    return undefined;
  }

  if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return undefined;
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (calendarDate.getUTCFullYear() !== year || calendarDate.getUTCMonth() !== month - 1 || calendarDate.getUTCDate() !== day) return undefined;
  if (meridiem === "pm" && hour < 12) hour += 12;
  if (meridiem === "am" && hour === 12) hour = 0;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${year}-${p(month)}-${p(day)}T${p(hour)}:${p(minute)}:${p(second)}`;
}

export function parsePaymentText(raw: string): ParsedPayment {
  const text = raw.replace(/\r/g, "").replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
  const lower = text.toLowerCase();
  const source: ParsedPayment["source"] =
    /google\s?pay|g\s?pay/.test(lower) ? "gpay" : /phonepe/.test(lower) ? "phonepe" :
    /paytm/.test(lower) ? "paytm" : /whatsapp/.test(lower) ? "whatsapp" :
    /bank|neft|imps|rtgs/.test(lower) ? "bank" : "unknown";

  const currencyAmounts = [...text.matchAll(/(?:₹|Rs\.?|INR)\s*([\d,]+(?:\.\d{1,2})?)/gi)]
    .map(match => match[1]);
  // OCR sometimes renders the rupee glyph as an asterisk. Accept that fallback
  // only when it appears as a standalone amount line, not anywhere in the text.
  const glyphFallbackAmounts = [...text.matchAll(/^\s*\*\s*([\d,]+(?:\.\d{1,2})?)\s*$/gm)]
    .map(match => match[1]);
  const amountMatches = [...new Set([...currencyAmounts, ...glyphFallbackAmounts])]
    .map(value => Number(value.replace(/,/g, "")))
    .filter(amount => Number.isFinite(amount) && amount > 0);
  const amountCandidates = [...new Set(amountMatches)];
  const amount = amountCandidates.length === 1 ? amountCandidates[0] : undefined;
  const ref = text.match(/(?:UPI\s*(?:transaction\s*)?(?:ID|ref(?:erence)?(?:\s*(?:no|id)\.?)?)|UTR(?:\s*(?:no|number))?|Transaction\s*(?:ID|ref(?:erence)?(?:\s*(?:no|id)\.?)?)|RRN|Ref(?:erence)?\s*(?:ID|No\.?))\s*[:\-#]?\s*([A-Z0-9][A-Z0-9-]{5,34})/i);
  const upis = [...text.matchAll(/\b[A-Z0-9._-]{2,}@[A-Z]{2,}\b/gi)].map(match => match[0]);
  // A labelled "To: NAME" line (the bank-registered name) is more reliable than a loose "To NAME" heading line.
  const labelledReceiver = text.match(/^\s*to\s*:[^\n]*(?:\n(?!\s*(?:from|paid\s+by|debited\s+from)\b)[^\n]*)?/im)?.[0];
  const receiverBlock = labelledReceiver ?? text.match(/(?:paid\s+to|payment\s+to|sent\s+to|receiver|beneficiary|credited\s+to|^\s*to\b)\s*:?[^\n]*(?:\n(?!\s*(?:from|paid\s+by|debited\s+from)\b)[^\n]*)?/im)?.[0] ?? "";
  const payerBlock = text.match(/(?:paid\s+by|debited\s+from|payer|sender|^\s*from)\s*:?[^\n]*(?:\n(?!\s*(?:google\s+transaction|upi\s+transaction|transaction\s+id)\b)[^\n]*)?/im)?.[0] ?? "";
  const to = receiverBlock.match(/(?:paid\s+to|payment\s+to|sent\s+to|receiver|beneficiary|credited\s+to|^\s*to\b)\s*:?\s*(?:name\s*:?\s*)?([^\n@]{2,70})/i);
  const by = payerBlock.match(/(?:paid\s+by|debited\s+from|payer|sender|^\s*from)\s*:?\s*(?:name\s*:?\s*)?([^\n@]{2,100})/i);
  // Masked UPI local-parts are retained as partial identifiers, never treated as full proof.
  const upiPattern = /[\p{L}\p{N}._*+•-]{2,}@[\p{L}]{2,}/iu;
  const receiverUpi = receiverBlock.match(upiPattern)?.[0];
  const payerUpi = payerBlock.match(upiPattern)?.[0];
  const note = text.match(/(?:Note|Message|Remarks?|Purpose)\s*:?\s*([^\n]{2,100})/i);
  const bank = text.match(/(?:Bank|Payment app|App)\s*:?\s*([A-Za-z0-9 &.-]{2,60})/i);
  const statusSignals = [
    /\b(failed|declined|unsuccessful|rejected|cancelled|reversed)\b/i.test(text) ? "failed" : null,
    /\b(pending|processing|in progress|awaiting)\b/i.test(text) ? "pending" : null,
    /\b(completed|successful(?:ly)?|success|paid)\b/i.test(text) ? "success" : null,
  ].filter((value): value is "failed" | "pending" | "success" => value !== null);
  // Conflicting status words are not evidence of the payment's final state.
  const status: ParsedPayment["status"] | undefined =
    statusSignals.length === 1 ? statusSignals[0] : undefined;

  const out: ParsedPayment = {
    amount,
    amountCandidates,
    status,
    source,
    referenceId: ref?.[1],
    upiId: receiverUpi ?? (upis.length === 1 ? upis[0] : undefined),
    payerUpiId: payerUpi,
    paidTo: to?.[1].trim(),
    paidBy: by?.[1].trim(),
    paidAt: parseDate(text),
    bankOrApp: bank?.[1].trim() || (
      source === "gpay" ? "Google Pay" :
      source === "phonepe" ? "PhonePe" :
      source === "paytm" ? "Paytm" :
      source === "whatsapp" ? "WhatsApp" :
      source === "bank" ? "Bank application" : undefined
    ),
    purpose: note?.[1].trim(),
    evidence: "screenshot_unverified",
    missing: [],
  };
  if (amountCandidates.length > 1) {
    out.missing.push("amount (multiple candidates)");
  } else if (out.amount === undefined) {
    out.missing.push("amount");
  }
  for (const k of ["status", "referenceId", "paidAt", "paidTo", "paidBy", "upiId", "bankOrApp"] as const) {
    if (out[k] === undefined) out.missing.push(k);
  }
  return out;
}
