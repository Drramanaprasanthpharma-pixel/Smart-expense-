import { describe, expect, it } from "vitest";
import { buildOcrMetadata, failedOcrMetadata } from "../lib/ocr/confidence";
import { parsePaymentText } from "../lib/ocr/parse";
import { describeReason } from "../lib/intake-reasons";
import { equalPercents } from "../lib/allocation";

const L = (rows: [number, string][]) => rows.map(([confidence, text]) => ({ confidence, text }));
const gpay = L([[97, "Google Pay"], [97, "Paid to"], [96, "ABC MEDICAL SUPPLIERS"], [91, "abc@okaxis"], [93, "₹5,000"], [96, "Completed"], [94, "15 Dec 2026, 3:45 pm"], [95, "UPI transaction ID"], [88, "123456789012"]]);
const text = (l: { text: string }[]) => l.map(x => x.text).join("\n");

describe("buildOcrMetadata", () => {
  it("assigns each field the confidence of the line it was read from", () => {
    const parsed = parsePaymentText(text(gpay));
    const m = buildOcrMetadata(gpay, parsed, text(gpay));
    expect(parsed.amount).toBe(5000);
    expect(m.field_confidence).toEqual({ amount: 93, paidAt: 94, status: 96, referenceId: 88 });
    expect(m.status_explicit).toBe(true);
    expect(m.confidence).toBeGreaterThan(85);
    expect(m.failed).toBe(false);
  });
  it('"Paid to" alone is not explicit success', () => {
    const lines = L([[95, "Paid to"], [95, "Shop"], [95, "₹300"], [95, "15 Dec 2026"], [95, "UTR 123456789012"]]);
    const parsed = parsePaymentText(text(lines));
    expect(parsed.status).toBe("success");               // the parser treats "paid" as success...
    expect(buildOcrMetadata(lines, parsed, text(lines)).status_explicit).toBe(false); // ...but it is not evidence
  });
  it("a weak line lowers only that field", () => {
    const lines = gpay.map(l => (l.text === "₹5,000" ? { ...l, confidence: 52 } : l));
    const m = buildOcrMetadata(lines, parsePaymentText(text(lines)), text(lines));
    expect(m.field_confidence.amount).toBe(52);
    expect(m.field_confidence.status).toBe(96);
  });
  it("does not match an amount inside a longer number", () => {
    const lines = L([[99, "UPI Ref 95000123456"], [60, "₹5,000"]]);
    const m = buildOcrMetadata(lines, { amount: 5000, source: "unknown", evidence: "screenshot_unverified", missing: [] }, text(lines));
    expect(m.field_confidence.amount).toBe(60);
  });
  it("reports failure explicitly", () => {
    expect(failedOcrMetadata("boom")).toMatchObject({ failed: true, confidence: 0, error: "boom" });
  });
});

describe("describeReason", () => {
  it("explains every code the database can return in plain language", () => {
    const codes = ["amount_missing", "amount_ambiguous", "amount_out_of_range", "status_pending", "status_failed", "status_unclear", "date_missing", "date_in_future", "date_too_old",
      "reference_missing", "duplicate_reference", "duplicate_screenshot", "duplicate_transaction", "low_confidence", "confidence_unavailable", "ocr_failed", "auto_record_disabled", "posting_failed"];
    for (const code of codes) expect(describeReason({ code })).not.toBe("This upload needs a quick check.");
    expect(describeReason({ code: "low_confidence", field: "amount", confidence: 60, required: 80 })).toMatch(/amount.*60%.*80%/);
  });
});

describe("equalPercents", () => {
  it("always totals exactly 100", () => {
    for (let n = 1; n <= 12; n++) expect(Math.round(equalPercents(n).reduce((a, b) => a + b, 0) * 10000) / 10000).toBe(100);
    expect(equalPercents(3)).toEqual([33.3333, 33.3333, 33.3334]);
  });
  it("rejects zero partners", () => { expect(() => equalPercents(0)).toThrow(); });
});

import { isIsoDate } from "../lib/dates";
describe("isIsoDate (regression: the old regex could never match a real date)", () => {
  it("accepts real dates and rejects everything else", () => {
    expect(isIsoDate("2026-12-15")).toBe(true);
    expect(isIsoDate("2026-02-29")).toBe(false);
    expect(isIsoDate("15-12-2026")).toBe(false);
    expect(isIsoDate("")).toBe(false);
  });
});

describe("parser regressions found while testing auto-recording", () => {
  it('"Total Amount" is not a payee heading ("To" matched inside "Total")', () => {
    const p = parsePaymentText("Cash Receipt\nTotal Amount: Rs. 750.00\nPaid in cash. Thank you!");
    expect(p.paidTo).toBeUndefined();
  });
  it("a failure message that mentions 'successfully' is a status conflict, not a final state", () => {
    expect(parsePaymentText("Payment failed\nRefund initiated successfully").status).toBeUndefined();
  });
});
