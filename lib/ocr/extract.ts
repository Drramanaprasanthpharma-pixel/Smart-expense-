import type {
  Confidence, DocumentType, ExtractedPayment, Field, OcrLine, PaymentStatus, TransactionSource,
} from "./types";

/**
 * Turns OCR lines into payment fields. Pure and engine-independent.
 * Rules: never invent a value (an undetected field is simply absent), always attach a confidence,
 * and report other plausible values as alternatives. The result is a suggestion for a human to confirm.
 *
 * Tuned against real Tesseract output, which (importantly) usually DROPS the rupee symbol, so the
 * amount is found mainly by being the largest numeric text on the screen.
 */

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const rank = { low: 0, medium: 1, high: 2 } as const;

const tidy = (s: string) => s.replace(/[\u200b-\u200d\ufeff]/g, "").replace(/\s+/g, " ").trim();
const down = (c: Confidence): Confidence => (c === "high" ? "medium" : "low");
/** Lower a confidence when the OCR engine itself was unsure about the line. */
function byOcr(base: Confidence, ocr: number): Confidence {
  if (ocr < 50) return "low";
  if (ocr < 75 && base === "high") return "medium";
  return base;
}
const uniq = <T,>(a: T[]) => [...new Set(a)];

interface Ln extends OcrLine { i: number }

// ---------------------------------------------------------------- amount
const AMOUNT_NUM = /(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d{1,8}(?:\.\d{1,2})?)/g;
const AMOUNT_NOISE = /balance|available|limit|cashback|reward|points|discount|convenience|\bfee\b|charge|\bgst\b|\btax\b|account|a\/c|\bno\.?\s*\d/i;
const ID_LABEL = /\b(?:utr|rrn|ref(?:erence)?|transaction|txn|id|mobile|phone|contact|order|invoice|bill)\b/i;

function numbersIn(text: string) {
  const out: { raw: string; value: string; index: number; end: number }[] = [];
  for (const m of text.matchAll(AMOUNT_NUM)) {
    const before = text[m.index! - 1] ?? " ";
    const after = text[m.index! + m[0].length] ?? " ";
    if (/[A-Za-z0-9]/.test(before) || /[A-Za-z0-9]/.test(after) && !/^\./.test(after)) continue; // part of an ID/word
    const value = m[0].replace(/,/g, "");
    const n = Number(value);
    if (!(n > 0) || n > 99_999_999) continue;
    if (/^(19|20)\d\d$/.test(value)) continue; // a year
    out.push({ raw: m[0], value, index: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

function detectAmount(lines: Ln[]): Field | undefined {
  const heights = lines.map(l => l.height ?? 0).filter(h => h > 0).sort((a, b) => a - b);
  const median = heights.length ? heights[Math.floor(heights.length / 2)] : 0;
  const cands: { value: string; score: number; ocr: number; strong: boolean; lineOnly: boolean; tall: boolean }[] = [];

  for (const l of lines) {
    const t = l.text;
    const nums = numbersIn(t);
    if (!nums.length) continue;
    const tall = median > 0 && (l.height ?? 0) >= median * 1.5;
    const stripped = t.replace(/[^\dA-Za-z]/g, "");
    const lineOnly = nums.length === 1 && /^[^A-Za-z0-9]{0,3}\s*(?:₹|Rs\.?|INR)?\s*[\d,]+(?:\.\d{1,2})?\s*$/i.test(t) && /^\d+$/.test(stripped);
    for (const n of nums) {
      const before = t.slice(0, n.index);
      const hasCur = /(?:₹|Rs\.?|INR)\s*$/i.test(before);
      const labelled = /(?:total|amount|paid|payable|debited|sent|net)\s*(?:amount|payable|paid)?\s*[:\-]?\s*(?:₹|Rs\.?|INR)?\s*$/i.test(before);
      const sub = /sub\s*-?\s*total/i.test(before);
      if (!hasCur && !labelled && !lineOnly) continue;
      if (AMOUNT_NOISE.test(t) && !labelled) continue;
      if (!hasCur && !labelled && ID_LABEL.test(t)) continue;
      // A bare 10+ digit-ish line is a phone/ID, and a bare number with no decimals and 9+ digits is not money.
      let score = 0;
      if (hasCur) score += 6;
      if (labelled) score += /total|payable/i.test(before) && !sub ? 4 : 3;
      if (sub) score -= 3;
      if (lineOnly) score += 3;
      if (tall) score += 4;
      cands.push({ value: n.value, score, ocr: l.confidence, strong: hasCur || labelled, lineOnly, tall });
    }
  }
  if (!cands.length) return undefined;
  cands.sort((a, b) => b.score - a.score || b.ocr - a.ocr);
  const best = cands[0];
  const others = uniq(cands.filter(c => c.value !== best.value).map(c => c.value)).slice(0, 4);
  let conf: Confidence;
  if (best.strong) conf = "high";
  else if (best.tall && best.ocr >= 85) conf = "high";
  else conf = "medium";
  conf = byOcr(conf, best.ocr);
  const rival = cands.find(c => c.value !== best.value && best.score - c.score <= 1);
  if (rival) conf = down(conf);
  return { value: best.value, confidence: conf, ...(others.length ? { alternatives: others } : {}) };
}

// ---------------------------------------------------------------- UPI ids
const UPI_RE = /([a-z0-9][a-z0-9._-]{1,}@[a-z][a-z0-9]{1,20})(?![a-z0-9@-])(?!\.[a-z])/gi;
const PAYER_CTX = /\b(?:from|paid\s*from|debited\s*from|your\s*upi|my\s*upi|sender|payer|paid\s*by|remitter)\b/i;

function upiIdsIn(text: string) {
  const norm = text.replace(/([A-Za-z0-9._-])\s*@\s*([A-Za-z])/g, "$1@$2"); // OCR sometimes spaces around @
  return [...norm.matchAll(UPI_RE)].map(m => m[1].toLowerCase());
}

// ---------------------------------------------------------------- payee
const PAYEE_LABEL = /^(?:paid\s*to|payment\s*to|sent\s*to|money\s*sent\s*to|transferred\s*to|transfer\s*to|to|beneficiary(?:\s*name)?|payee(?:\s*name)?|receiver(?:\s*name)?|merchant(?:\s*name)?|banking\s*name)\b\s*[:\-]?\s*(.*)$/i;
const NOT_A_NAME = /^(?:upi|google\s*pay|gpay|phonepe|paytm|bhim|completed|successful|success|payment|pending|failed|transaction|bank|amount|date|status|paid|sent|from|to)\b/i;

function cleanName(raw: string): string | undefined {
  let s = tidy(raw).replace(/\S+@\S+/g, "").replace(/[|•*_=]+/g, " ");
  s = tidy(s).replace(/^[\s:.\-–]+|[\s:.\-–,]+$/g, "");
  const letters = (s.match(/[A-Za-z]/g) ?? []).length;
  if (letters < 2 || s.length > 60 || s.length < 2) return undefined;
  if (NOT_A_NAME.test(s) || /^\d/.test(s) || /\d{5,}/.test(s)) return undefined;
  if (letters < s.replace(/[\s.&'()\-\/,]/g, "").length * 0.6) return undefined; // mostly digits/symbols
  return s;
}

function detectPayee(lines: Ln[], upiLineIdx: number[]): { field?: Field; labelLine?: number } {
  for (let k = 0; k < lines.length; k++) {
    const l = lines[k];
    const m = l.text.match(PAYEE_LABEL);
    if (!m) continue;
    let name = cleanName(m[1] ?? "");
    let ocr = l.confidence;
    if (!name && !tidy(m[1] ?? "") ) {
      const next = lines[k + 1];
      if (next) { name = cleanName(next.text); ocr = Math.min(ocr, next.confidence); }
    }
    if (name) {
      const strong = /^(?:paid|payment|sent|money|transfer|beneficiary|payee|receiver|merchant|banking)/i.test(l.text);
      return { field: { value: name, confidence: byOcr(strong ? "high" : "medium", ocr >= 90 ? 100 : ocr >= 70 ? 80 : 60) }, labelLine: k };
    }
  }
  // Fallback: the text line right above a UPI id often is the receiver's name. This is a guess, so "low".
  for (const idx of upiLineIdx) {
    const above = lines[idx - 1];
    const name = above && cleanName(above.text);
    if (name && above && !PAYER_CTX.test(above.text) && !PAYEE_LABEL.test(above.text)) {
      return { field: { value: name, confidence: "low" } };
    }
  }
  return {};
}

// ---------------------------------------------------------------- transaction id
const TXN_PATTERNS: { re: RegExp; pri: number }[] = [
  { re: /google\s*transaction\s*id/i, pri: 1 },
  { re: /upi\s*(?:transaction\s*)?(?:ref(?:erence)?\.?\s*(?:no|id|number|num)?\.?|txn\s*id|transaction\s*id)|\butr\b(?:\s*(?:no|number|num)\.?)?|\brrn\b/i, pri: 3 },
  { re: /transaction\s*(?:id|ref(?:erence)?(?:\s*(?:no|number))?)|\btxn\s*(?:id|no)\b|\bref(?:erence)?\s*(?:id|no|number)\b|payment\s*id|order\s*id/i, pri: 2 },
];

function takeToken(rest: string): string | undefined {
  const m = rest.replace(/^[\s:#.\-–]+/, "").match(/^([A-Za-z0-9][A-Za-z0-9\- ]{6,45})/);
  if (!m) return undefined;
  let tok = m[1].trim();
  if (/^[\d\s-]+$/.test(tok)) tok = tok.replace(/[\s-]/g, ""); // digits split by spaces
  else tok = tok.split(/\s+/)[0];
  if (tok.length < 8 || tok.length > 35 || (tok.match(/\d/g) ?? []).length < 6) return undefined;
  if (/@/.test(tok)) return undefined;
  return tok;
}

function detectTransactionId(lines: Ln[]): Field | undefined {
  type C = { value: string; pri: number; ocr: number };
  const found: C[] = [];
  lines.forEach((l, k) => {
    for (const p of TXN_PATTERNS) {
      const m = l.text.match(p.re);
      if (!m) continue;
      const after = l.text.slice(m.index! + m[0].length);
      let tok = takeToken(after);
      let ocr = l.confidence;
      if (!tok && !/[A-Za-z0-9]{6,}/.test(after) && lines[k + 1]) { tok = takeToken(lines[k + 1].text); ocr = Math.min(ocr, lines[k + 1].confidence); }
      if (tok) found.push({ value: tok, pri: p.pri, ocr });
      break; // first matching pattern wins for this line
    }
  });
  if (found.length) {
    found.sort((a, b) => b.pri - a.pri || b.ocr - a.ocr);
    const b = found[0];
    let conf: Confidence = b.pri === 3 ? "high" : b.pri === 2 ? "medium" : "low";
    if (b.pri === 2 && /^\d{12}$/.test(b.value)) conf = "high";
    conf = byOcr(conf, b.ocr);
    const alts = uniq(found.filter(f => f.value !== b.value).map(f => f.value)).slice(0, 3);
    return { value: b.value, confidence: conf, ...(alts.length ? { alternatives: alts } : {}) };
  }
  for (const l of lines) { // standalone 12-digit number = typical UPI reference
    const m = l.text.trim().match(/^(\d{12})$/);
    if (m) return { value: m[1], confidence: "low" };
  }
  return undefined;
}

// ---------------------------------------------------------------- date & time
interface Parsed { date: string; time?: string; ambiguous: boolean; ocr: number }
const TIME_RE = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp]\.?[Mm]\.?)?/;
const pad = (n: number) => String(n).padStart(2, "0");
const validDate = (y: number, m: number, d: number) => {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};
function parseTime(s: string): string | undefined {
  const m = s.match(TIME_RE);
  if (!m) return undefined;
  let h = Number(m[1]); const mi = Number(m[2]); const ap = m[4]?.replace(/\./g, "").toLowerCase();
  if (mi > 59) return undefined;
  if (ap) { if (h < 1 || h > 12) return undefined; if (ap === "pm" && h < 12) h += 12; if (ap === "am" && h === 12) h = 0; }
  if (h > 23) return undefined;
  return `${pad(h)}:${pad(mi)}`;
}

function datesIn(l: Ln, next?: Ln): Parsed[] {
  const t = l.text; const out: Parsed[] = [];
  const timeAfter = (end: number) => parseTime(t.slice(end)) ?? (next && /^\s*\d{1,2}:\d{2}/.test(next.text) ? parseTime(next.text) : undefined);
  const push = (y: number, mo: number, d: number, end: number, ambiguous: boolean) => {
    if (validDate(y, mo, d)) out.push({ date: `${y}-${pad(mo)}-${pad(d)}`, time: timeAfter(end), ambiguous, ocr: l.confidence });
  };
  for (const m of t.matchAll(/\b(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})\b/g)) push(+m[1], +m[2], +m[3], m.index! + m[0].length, false);
  for (const m of t.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?[\s\-\/.,]*([A-Za-z]{3,9})\.?,?[\s\-\/.,]*(\d{4})\b/g)) {
    const mo = MONTHS[m[2].slice(0, 3).toLowerCase()]; if (mo) push(+m[3], mo, +m[1], m.index! + m[0].length, false);
  }
  for (const m of t.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/g)) {
    const mo = MONTHS[m[1].slice(0, 3).toLowerCase()]; if (mo) push(+m[3], mo, +m[2], m.index! + m[0].length, false);
  }
  for (const m of t.matchAll(/\b(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})\b/g)) {
    const a = +m[1], b = +m[2], y = +m[3], end = m.index! + m[0].length;
    if (validDate(y, b, a)) push(y, b, a, end, a <= 12 && b <= 12 && a !== b); // India: DD/MM/YYYY
    else if (validDate(y, a, b)) push(y, a, b, end, true);
  }
  return out;
}

function detectPaidAt(lines: Ln[]): Field | undefined {
  const all: Parsed[] = [];
  lines.forEach((l, k) => all.push(...datesIn(l, lines[k + 1])));
  if (!all.length) return undefined;
  const withTime = all.filter(p => p.time);
  const best = (withTime.length ? withTime : all)[0];
  const value = best.time ? `${best.date}T${best.time}` : best.date;
  let conf: Confidence = best.ambiguous ? "medium" : "high";
  conf = byOcr(conf, best.ocr);
  const alts = uniq(all.map(p => (p.time ? `${p.date}T${p.time}` : p.date)).filter(v => v !== value)).slice(0, 3);
  return { value, confidence: conf, ...(alts.length ? { alternatives: alts } : {}) };
}

// ---------------------------------------------------------------- status
function detectStatus(lines: Ln[]): Field | undefined {
  const hits: { v: PaymentStatus; ocr: number }[] = [];
  for (const l of lines) {
    const t = l.text;
    if (/\b(?:failed|failure|declined|unsuccessful|rejected|cancell?ed|reversed)\b/i.test(t)) hits.push({ v: "failed", ocr: l.confidence });
    else if (/\b(?:pending|processing|in\s*progress|awaiting)\b/i.test(t)) hits.push({ v: "pending", ocr: l.confidence });
    else if (/\b(?:successful(?:ly)?|success|completed)\b/i.test(t)) hits.push({ v: "success", ocr: l.confidence });
  }
  if (!hits.length) return undefined;
  const pick = hits.find(h => h.v === "failed") ?? hits.find(h => h.v === "pending") ?? hits[0];
  const mixed = new Set(hits.map(h => h.v)).size > 1;
  let conf: Confidence = mixed ? "medium" : "high";
  conf = byOcr(conf, pick.ocr >= 80 ? 100 : 60);
  return { value: pick.v, confidence: conf };
}

// ---------------------------------------------------------------- app / bank / type
const APPS: { re: RegExp; name: string; source: TransactionSource }[] = [
  { re: /google\s*pay|\bg\s?pay\b|\bgpay\b/i, name: "Google Pay", source: "gpay" },
  { re: /phone\s?pe/i, name: "PhonePe", source: "phonepe" },
  { re: /paytm/i, name: "Paytm", source: "paytm" },
  { re: /whatsapp/i, name: "WhatsApp Pay", source: "whatsapp" },
  { re: /\bbhim\b/i, name: "BHIM", source: "unknown" },
  { re: /amazon\s*pay/i, name: "Amazon Pay", source: "unknown" },
  { re: /\bcred\b/i, name: "CRED", source: "unknown" },
  { re: /mobikwik/i, name: "MobiKwik", source: "unknown" },
];
const BANKS: [RegExp, string][] = [
  [/state\s*bank\s*of\s*india|\bsbi\b/i, "State Bank of India"], [/hdfc\s*bank/i, "HDFC Bank"], [/icici\s*bank/i, "ICICI Bank"],
  [/axis\s*bank/i, "Axis Bank"], [/kotak/i, "Kotak Mahindra Bank"], [/indian\s*overseas\s*bank|\biob\b/i, "Indian Overseas Bank"],
  [/indian\s*bank/i, "Indian Bank"], [/canara\s*bank/i, "Canara Bank"], [/bank\s*of\s*baroda|\bbob\b/i, "Bank of Baroda"],
  [/punjab\s*national|\bpnb\b/i, "Punjab National Bank"], [/union\s*bank/i, "Union Bank of India"], [/yes\s*bank/i, "Yes Bank"],
  [/idfc/i, "IDFC First Bank"], [/federal\s*bank/i, "Federal Bank"], [/indusind/i, "IndusInd Bank"], [/karur\s*vysya/i, "Karur Vysya Bank"],
];

function detectApp(text: string, hasUpiId: boolean) {
  const app = APPS.find(a => a.re.test(text));
  const bank = BANKS.find(([re]) => re.test(text));
  const transferWords = /\b(?:neft|imps|rtgs|fund\s*transfer|bank\s*transfer|net\s*banking)\b/i.test(text);
  let docType: DocumentType = "upi";
  if (app || hasUpiId || /\bupi\b/i.test(text)) docType = "upi";
  else if (transferWords || bank) docType = "bank_transfer";
  else if (/\b(?:invoice|gst|tax\s*invoice|bill\s*no)\b/i.test(text)) docType = "invoice";
  else if (/\b(?:cash|receipt)\b/i.test(text)) docType = "cash_receipt";
  if (docType === "bank_transfer" && !transferWords && !bank) docType = "upi";
  let source: TransactionSource = "unknown";
  if (app) source = app.source;
  else if (docType === "bank_transfer") source = "bank";
  else if (docType === "cash_receipt") source = "cash";
  const name = app?.name ?? (docType === "bank_transfer" ? bank?.[1] : undefined);
  const field: Field | undefined = name ? { value: name, confidence: "high" } : undefined;
  return { field, source, docType };
}

// ---------------------------------------------------------------- main
export function extractPaymentDetails(input: OcrLine[], meta: { engine: string; extractedAt?: string } = { engine: "unknown" }): ExtractedPayment {
  const lines: Ln[] = input
    .map((l, i) => ({ ...l, text: tidy(l.text), i }))
    .filter(l => l.text.length > 0)
    .map((l, i) => ({ ...l, i }));
  const text = lines.map(l => l.text).join("\n");
  const alnum = (text.match(/[A-Za-z0-9]/g) ?? []).length;
  const readable = alnum >= 3;
  const base: ExtractedPayment = {
    schema: 2, engine: meta.engine, extracted_at: meta.extractedAt ?? new Date().toISOString(),
    readable, text: text.slice(0, 12000), source: "unknown", document_type: "upi", notes: [],
  };
  if (!readable) {
    base.notes.push("The image could not be read. Try a sharper, uncropped screenshot, or enter the details yourself.");
    return base;
  }

  // UPI ids and their roles
  const idLines: { id: string; line: number }[] = [];
  lines.forEach((l, k) => upiIdsIn(l.text).forEach(id => idLines.push({ id, line: k })));
  const payee = detectPayee(lines, idLines.map(x => x.line));
  const inPayerCtx = (line: number) => PAYER_CTX.test(lines[line].text) || (line > 0 && PAYER_CTX.test(lines[line - 1].text) && !/^\S*@\S*$/.test(lines[line - 1].text));
  const payerIds = idLines.filter(x => inPayerCtx(x.line));
  const otherIds = idLines.filter(x => !inPayerCtx(x.line));
  let payeeUpi: Field | undefined;
  let payerUpi: Field | undefined;
  if (otherIds.length) {
    const near = payee.labelLine !== undefined ? otherIds.find(x => x.line >= payee.labelLine! && x.line <= payee.labelLine! + 3) : undefined;
    const pick = near ?? otherIds[0];
    const conf: Confidence = near ? "high" : otherIds.length === 1 && !payerIds.length ? "medium" : "medium";
    payeeUpi = { value: pick.id, confidence: byOcr(conf, lines[pick.line].confidence), ...(otherIds.length > 1 ? { alternatives: uniq(otherIds.map(x => x.id).filter(v => v !== pick.id)).slice(0, 3) } : {}) };
  }
  if (payerIds.length) payerUpi = { value: payerIds[0].id, confidence: byOcr("high", lines[payerIds[0].line].confidence) };
  else if (payeeUpi?.alternatives?.length) payerUpi = { value: payeeUpi.alternatives[0], confidence: "low" };
  if (payerUpi && payeeUpi && payerUpi.value === payeeUpi.value) payerUpi = undefined;

  const amount = detectAmount(lines);
  const txn = detectTransactionId(lines);
  const paidAt = detectPaidAt(lines);
  const status = detectStatus(lines);
  const { field: appField, source, docType } = detectApp(text, idLines.length > 0);

  const out: ExtractedPayment = { ...base, source, document_type: docType };
  if (amount) out.amount = amount;
  if (payee.field) out.payee_name = payee.field;
  if (payeeUpi) out.payee_upi_id = payeeUpi;
  if (payerUpi) out.payer_upi_id = payerUpi;
  if (txn) out.transaction_id = txn;
  if (paidAt) out.paid_at = paidAt;
  if (status) out.status = status;
  if (appField) out.payment_app = appField;

  if (alnum < 20) out.notes.push("Very little text could be read. Check every field against the screenshot.");
  if (!amount) out.notes.push("No amount was detected. Enter it from the screenshot.");
  else if (amount.confidence === "low") out.notes.push("The amount was hard to read. Please compare it with the screenshot.");
  if (amount?.alternatives?.length) out.notes.push("More than one amount was found. Check you have the payment total.");
  if (!txn && docType !== "cash_receipt" && docType !== "invoice") out.notes.push("No transaction ID / UTR was detected. Without it, duplicate payments cannot be caught by reference.");
  if (!status && docType !== "cash_receipt" && docType !== "invoice") out.notes.push("The payment status is not clearly visible. Confirm it is successful.");
  if (paidAt && /T/.test(paidAt.value) === false) out.notes.push("No payment time was visible.");
  if (paidAt?.confidence === "medium" && lines.some(l => datesIn(l).some(p => p.ambiguous))) {
    out.notes.push("The date could be day/month or month/day. It was read as day/month (India).");
  }
  return out;
}

export { rank as confidenceRank };
