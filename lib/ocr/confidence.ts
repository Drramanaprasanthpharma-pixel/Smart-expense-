import type { ParsedPayment } from "./parse";

export interface OcrLine { text: string; confidence: number }

/** Stored with the intake row. The database decides automatic recording from this plus the parsed fields. */
export interface OcrMetadata {
  confidence: number;                         // overall, 0-100
  field_confidence: Partial<Record<"amount" | "paidAt" | "status" | "referenceId", number>>;
  status_explicit: boolean;                   // an explicit "successful/completed" word was read (not just "Paid to")
  failed: boolean;
  lines: number;
  error?: string;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const digitsOnly = (s: string) => s.replace(/[\s,]/g, "");
const round1 = (n: number) => Math.round(n * 10) / 10;
const best = (values: number[]) => (values.length ? round1(Math.max(...values)) : undefined);

function amountVariants(amount: number): string[] {
  const plain = String(amount);
  return [...new Set([plain, amount.toFixed(2), Number.isInteger(amount) ? `${amount}.00` : plain])];
}

/** Does `line` contain `variant` as a whole number (not as part of a longer digit run)? */
function hasNumber(line: string, variant: string): boolean {
  const flat = digitsOnly(line);
  let from = 0;
  for (;;) {
    const at = flat.indexOf(variant, from);
    if (at < 0) return false;
    const before = flat[at - 1] ?? "";
    const after = flat[at + variant.length] ?? "";
    if (!/\d/.test(before) && !(/\d/.test(after) || (after === "." && /\d/.test(flat[at + variant.length + 1] ?? "")))) return true;
    from = at + 1;
  }
}

const SUCCESS_WORD = /\b(?:completed|successful(?:ly)?|success)\b/i;
const STATUS_WORD: Record<string, RegExp> = {
  success: SUCCESS_WORD,
  pending: /\b(?:pending|processing|in progress|awaiting)\b/i,
  failed: /\b(?:failed|declined|unsuccessful|rejected|cancelled|reversed)\b/i,
};

function lineHasDate(line: string, iso: string): boolean {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return false;
  const [year, month, day] = [m[1], Number(m[2]), Number(m[3])];
  const l = line.toLowerCase();
  if (!l.includes(year) && !l.includes(year.slice(2))) return false;
  if (!new RegExp(`(^|\\D)0?${day}(\\D|$)`).test(l)) return false;
  return l.includes(MONTHS[month - 1]) || new RegExp(`(^|\\D)0?${month}(\\D|$)`).test(l);
}

/** Per-field OCR confidence = confidence of the line(s) the value was actually read from. */
export function buildOcrMetadata(lines: OcrLine[], parsed: ParsedPayment, rawText: string): OcrMetadata {
  const usable = lines.filter(l => l.text.trim().length > 0);
  const weight = usable.reduce((s, l) => s + l.text.trim().length, 0);
  const overall = weight ? usable.reduce((s, l) => s + l.confidence * l.text.trim().length, 0) / weight : 0;

  const field_confidence: OcrMetadata["field_confidence"] = {};
  if (parsed.amount !== undefined) {
    const variants = amountVariants(parsed.amount);
    const c = best(usable.filter(l => variants.some(v => hasNumber(l.text, v))).map(l => l.confidence));
    if (c !== undefined) field_confidence.amount = c;
  }
  if (parsed.paidAt) {
    const c = best(usable.filter(l => lineHasDate(l.text, parsed.paidAt!)).map(l => l.confidence));
    if (c !== undefined) field_confidence.paidAt = c;
  }
  if (parsed.status) {
    const c = best(usable.filter(l => STATUS_WORD[parsed.status!].test(l.text)).map(l => l.confidence));
    if (c !== undefined) field_confidence.status = c;
  }
  if (parsed.referenceId) {
    const ref = parsed.referenceId.toUpperCase().replace(/\s/g, "");
    const c = best(usable.filter(l => l.text.toUpperCase().replace(/\s/g, "").includes(ref)).map(l => l.confidence));
    if (c !== undefined) field_confidence.referenceId = c;
  }
  return {
    confidence: round1(overall),
    field_confidence,
    status_explicit: parsed.status === "success" && SUCCESS_WORD.test(rawText),
    failed: false,
    lines: usable.length,
  };
}

export function failedOcrMetadata(error: string): OcrMetadata {
  return { confidence: 0, field_confidence: {}, status_explicit: false, failed: true, lines: 0, error };
}
