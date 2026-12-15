import { describe, expect, it } from "vitest";
import { buildFinancialOcrResult, parseFinancialText } from "../lib/financial-ocr";
import { parsePaymentText } from "../lib/ocr/parse";

describe("financial payment OCR extraction", () => {
  it("extracts labeled UPI receiver, amount, status, provider, and UTR", () => {
    const r = buildFinancialOcrResult(`Google Pay
Payment successful
Amount paid: ₹5,000
Paid to: ABC Medical Suppliers abc@okaxis
Paid by: Raman payer@okhdfcbank
UPI transaction ID: 123456789012
15-12-2026`);
    expect(r.amount_candidates).toContain("5000");
    expect(r.receiver_name).toContain("ABC Medical Suppliers");
    expect(r.receiver_upi_id).toBe("abc@okaxis");
    expect(r.payer_upi_id).toBe("payer@okhdfcbank");
    expect(r.reference_candidates).toContain("123456789012");
    expect(r.transaction_status).toBe("success");
    expect(r.payment_app).toBe("gpay");
  });

  it("does not guess payer and receiver IDs based on arbitrary text order", () => {
    const r = parseFinancialText("PhonePe\n₹750\nmerchant@upi\ncustomer@upi\nPaid successfully");
    expect(r.receiver_upi_id).toBeNull();
    expect(r.payer_upi_id).toBeNull();
    expect(r.upi_ids).toEqual(["merchant@upi", "customer@upi"]);
  });

  it("leaves absent fields undetected rather than inventing values", () => {
    const r = buildFinancialOcrResult("Some unreadable text");
    expect(r.amount_candidates).toEqual([]);
    expect(r.receiver_name).toBeNull();
    expect(r.receiver_upi_id).toBeNull();
    expect(r.reference_candidates).toEqual([]);
    expect(r.transaction_status).toBeNull();
    expect(r.review_required).toBe(true);
  });

  it("marks ambiguous amounts and dates for manual review", () => {
    const r = buildFinancialOcrResult("Paid ₹500\nOriginal amount ₹550\n12/12/2026\n13/12/2026");
    expect(r.amount_candidates).toEqual(["500", "550"]);
    expect(r.date_candidates).toEqual(["12/12/2026", "13/12/2026"]);
    expect(r.notes.some(n => /Amount is missing or multiple/.test(n))).toBe(true);
    expect(r.notes.some(n => /Date is missing or multiple/.test(n))).toBe(true);
  });

  it("recognizes pending and failed statuses", () => {
    expect(parseFinancialText("Payment Pending").transaction_status).toBe("pending");
    expect(parseFinancialText("Transaction Failed").transaction_status).toBe("failed");
  });

  it("does not choose a final state when OCR text contains conflicting statuses", () => {
    expect(parseFinancialText("Payment failed\nRefund initiated successfully").transaction_status).toBeNull();
    expect(parseFinancialText("Payment processing\nPayment successful").transaction_status).toBeNull();
  });

  it("rejects impossible calendar dates", () => {
    expect(parsePaymentText("Paid ₹100\n31/02/2026").paidAt).toBeUndefined();
    expect(parsePaymentText("Paid ₹100\n29/02/2025").paidAt).toBeUndefined();
    expect(parsePaymentText("Paid ₹100\n28/02/2024").paidAt).toBe("2024-02-28T00:00:00");
  });
  it("extracts Google Pay details when OCR misreads the rupee glyph and labels To/From", () => {
    const parsed = parsePaymentText(`Google Pay
To M R Dayanand
+*eemr-2@okhdfcbank on Google Pay
*9,500
house rent
Completed
1 Nov 2026, 8:43pm
UPI transaction ID
630557535736
To: MR DAYANAND
+*eemr-2@okhdfcbank on Google Pay
From: RAMANAPRASANTH GOVIN (Tamilnad Mercantile Bank)
+*ehz-1@okaxis on Google Pay
Google transaction ID
CICAgPjZ48bJXQ`);
    expect(parsed.amount).toBe(9500);
    expect(parsed.status).toBe("success");
    expect(parsed.paidAt).toBe("2026-11-01T20:43:00");
    expect(parsed.paidTo).toContain("MR DAYANAND");
    expect(parsed.paidBy).toContain("RAMANAPRASANTH GOVIN");
    expect(parsed.upiId).toContain("@okhdfcbank");
    expect(parsed.payerUpiId).toContain("@okaxis");
    expect(parsed.referenceId).toBe("630557535736");
  });

});
