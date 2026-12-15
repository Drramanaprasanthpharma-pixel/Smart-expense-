import { describe, it, expect } from "vitest";
import { parsePaymentText } from "../lib/ocr/parse";

const gpay = `Google Pay
Completed
₹2,500
Paid to Sri Murugan Traders
murugan@oksbi
12 Dec 2026, 3:45 PM
UPI transaction ID
432109876543
Note: Raw material`;

describe("parsePaymentText", () => {
  it("extracts the key fields from a Google Pay style screenshot", () => {
    const r = parsePaymentText(gpay);
    expect(r.source).toBe("gpay");
    expect(r.amount).toBe(2500);
    expect(r.status).toBe("success");
    expect(r.upiId).toBe("murugan@oksbi");
    expect(r.paidTo).toBe("Sri Murugan Traders");
    expect(r.paidAt).toBe("2026-12-12T15:45:00");
    expect(r.referenceId).toBe("432109876543");
    expect(r.purpose).toBe("Raw material");
    expect(r.missing).toEqual(["paidBy"]);
  });
  it("always labels results as unverified screenshot evidence", () => {
    expect(parsePaymentText(gpay).evidence).toBe("screenshot_unverified");
  });
  it("flags missing purpose so the partner is asked for it", () => {
    const r = parsePaymentText("PhonePe\nPayment Successful\n₹800\nTransaction ID T2612121545123456\n12 Dec 2026, 10:05 AM");
    expect(r.source).toBe("phonepe");
    expect(r.missing).toContain("paidTo");
  });
  it("detects failed payments", () => {
    expect(parsePaymentText("Paytm\nPayment failed\n₹100").status).toBe("failed");
  });
  it("does not confuse a UTR with the amount", () => {
    const r = parsePaymentText("Bank transfer\nTransaction successful\n₹1,234.56\nUTR: 987654321012\nDate: 15/12/2026 09:45");
    expect(r.amount).toBe(1234.56);
    expect(r.referenceId).toBe("987654321012");
    expect(r.paidAt).toBe("2026-12-15T09:45:00");
  });
  it("does not auto-select when a screenshot contains multiple currency values", () => {
    const r = parsePaymentText("Payment successful\n₹500\nAvailable balance ₹10,000\nUTR 987654321012");
    expect(r.amount).toBeUndefined();
    expect(r.amountCandidates).toEqual([500, 10000]);
    expect(r.missing).toContain("amount (multiple candidates)");
  });
});
