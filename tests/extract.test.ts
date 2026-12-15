import { describe, expect, it } from "vitest";
import { extractPaymentDetails } from "../lib/ocr/extract";
import type { OcrLine } from "../lib/ocr/types";

// Lines below are REAL Tesseract output (confidence, text height) for the synthetic fixtures in tests/fixtures.
const L = (rows: [number, number, string][]): OcrLine[] => rows.map(([confidence, height, text]) => ({ confidence, height, text }));

const gpay = L([[97,45,"Google Pay"],[97,33,"Paid to"],[96,44,"ABC MEDICAL SUPPLIERS"],[91,41,"abc@okaxis"],[45,133,"5,000"],[96,52,"Completed"],[96,42,"15 Dec 2026, 3:45 pm"],[95,29,"UPI transaction ID"],[96,38,"123456789012"],[96,29,"Paid from"],[92,35,"HDFC Bank ****1234"],[94,28,"Your UPI ID"],[91,45,"priya.r@oksbi"]]);
const phonepe = L([[90,39,"PhonePe"],[96,55,"Payment Successful"],[97,37,"15 Dec 2026, 03:45 PM"],[87,124,"12,450.50"],[97,30,"Paid to"],[96,55,"Sri Murugan Traders"],[80,41,"murugan.traders@ybl"],[94,29,"Transaction ID"],[90,33,"T2612151545223870189512"],[96,28,"UTR"],[95,38,"612345678901"],[94,29,"Debited from"],[92,35,"ICICI Bank XX4321"]]);
const paytm = L([[91,49,"Paytm"],[96,55,"Payment Pending"],[63,99,"899.00"],[97,49,"To: Anand Stationery"],[86,42,"anand.stat@paytm"],[96,37,"16/12/2026 11:20 AM"],[93,35,"UPI Ref No: 698765432109"]]);
const bank = L([[96,45,"State Bank of India"],[93,42,"Fund Transfer - NEFT"],[96,37,"Transaction Successful"],[96,38,"Beneficiary Name"],[96,46,"Rajan Wholesale Pharma"],[96,29,"Amount"],[96,43,"Rs. 25,000.00"],[96,30,"Transaction Date"],[96,37,"14-12-2026 16:05:33"],[96,30,"UTR Number"],[90,37,"SBIN426123456789"],[96,30,"Debit Account"],[80,37,"XXXXXX7788"]]);
const receipt = L([[91,37,"SRI LAKSHMI MEDICALS"],[96,38,"Cash Receipt"],[97,32,"Date: 13/12/2026"],[96,33,"Paracetamol 500mg x 10     Rs. 450.00"],[95,33,"Syringes 5ml x 20         Rs. 300.00"],[96,35,"Total Amount: Rs. 750.00"],[96,34,"Paid in cash. Thank you!"]]);
const missing = L([[63,106,"300"],[97,38,"Sent"]]);

describe("extractPaymentDetails on real OCR output", () => {
  it("Google Pay (light): all fields, rupee symbol was dropped by OCR", () => {
    const r = extractPaymentDetails(gpay, { engine: "t" });
    expect(r.amount?.value).toBe("5000");
    expect(r.amount?.confidence).toBe("low"); // OCR was only 45% sure of the digits
    expect(r.payee_name?.value).toBe("ABC MEDICAL SUPPLIERS");
    expect(r.payee_upi_id?.value).toBe("abc@okaxis");
    expect(r.payer_upi_id?.value).toBe("priya.r@oksbi");
    expect(r.transaction_id).toMatchObject({ value: "123456789012", confidence: "high" });
    expect(r.paid_at?.value).toBe("2026-12-15T15:45");
    expect(r.status?.value).toBe("success");
    expect(r.payment_app?.value).toBe("Google Pay");
    expect(r.source).toBe("gpay"); expect(r.document_type).toBe("upi");
  });
  it("PhonePe (dark): UTR preferred over the app-specific transaction id", () => {
    const r = extractPaymentDetails(phonepe, { engine: "t" });
    expect(r.amount).toMatchObject({ value: "12450.50", confidence: "high" });
    expect(r.payee_name?.value).toBe("Sri Murugan Traders");
    expect(r.payee_upi_id?.value).toBe("murugan.traders@ybl");
    expect(r.transaction_id?.value).toBe("612345678901");
    expect(r.transaction_id?.alternatives).toContain("T2612151545223870189512");
    expect(r.paid_at?.value).toBe("2026-12-15T15:45");
    expect(r.status?.value).toBe("success");
    expect(r.source).toBe("phonepe");
  });
  it("Paytm pending: status pending, inline 'To:' payee, day>12 date", () => {
    const r = extractPaymentDetails(paytm, { engine: "t" });
    expect(r.amount?.value).toBe("899.00");
    expect(r.payee_name?.value).toBe("Anand Stationery");
    expect(r.payee_upi_id?.value).toBe("anand.stat@paytm");
    expect(r.transaction_id?.value).toBe("698765432109");
    expect(r.paid_at?.value).toBe("2026-12-16T11:20");
    expect(r.status?.value).toBe("pending");
  });
  it("Bank NEFT: labelled amount, beneficiary on next line, alphanumeric UTR, no UPI ids", () => {
    const r = extractPaymentDetails(bank, { engine: "t" });
    expect(r.amount).toMatchObject({ value: "25000.00", confidence: "high" });
    expect(r.payee_name?.value).toBe("Rajan Wholesale Pharma");
    expect(r.transaction_id?.value).toBe("SBIN426123456789");
    expect(r.paid_at?.value).toBe("2026-12-14T16:05");
    expect(r.status?.value).toBe("success");
    expect(r.payee_upi_id).toBeUndefined(); expect(r.payer_upi_id).toBeUndefined();
    expect(r.source).toBe("bank"); expect(r.document_type).toBe("bank_transfer");
    expect(r.payment_app?.value).toBe("State Bank of India");
  });
  it("Paper cash receipt: picks the Total, not line items; does not invent payee/status/UPI", () => {
    const r = extractPaymentDetails(receipt, { engine: "t" });
    expect(r.amount?.value).toBe("750.00");
    expect(r.amount?.alternatives).toEqual(expect.arrayContaining(["450.00", "300.00"]));
    expect(r.paid_at?.value).toBe("2026-12-13");
    expect(r.document_type).toBe("cash_receipt");
    expect(r.payee_name).toBeUndefined(); expect(r.status).toBeUndefined(); expect(r.transaction_id).toBeUndefined(); expect(r.payee_upi_id).toBeUndefined();
  });
  it("Missing fields: only amount found, everything else is absent (shown as 'Not detected')", () => {
    const r = extractPaymentDetails(missing, { engine: "t" });
    expect(r.amount?.value).toBe("300");
    expect(r.payee_name).toBeUndefined(); expect(r.transaction_id).toBeUndefined(); expect(r.paid_at).toBeUndefined(); expect(r.status).toBeUndefined();
    expect(r.notes.join(" ")).toMatch(/transaction ID/i);
  });
  it("Unreadable image: readable=false with a clear message", () => {
    const r = extractPaymentDetails(L([[95, 2000, ""]]), { engine: "t" });
    expect(r.readable).toBe(false); expect(r.amount).toBeUndefined(); expect(r.notes[0]).toMatch(/could not be read/i);
  });
});

describe("edge cases", () => {
  const x = (rows: [number, number, string][]) => extractPaymentDetails(L(rows), { engine: "t" });
  it("email addresses are not UPI ids", () => {
    expect(x([[95,30,"Paid to"],[95,40,"John Traders"],[95,30,"john@gmail.com"],[95,30,"Rs. 100"]]).payee_upi_id).toBeUndefined();
  });
  it("OCR spacing around @ is repaired", () => {
    expect(x([[95,30,"Paid to"],[95,40,"John Traders"],[95,30,"john @okaxis"],[95,30,"Completed"]]).payee_upi_id?.value).toBe("john@okaxis");
  });
  it("transaction id on the line after its label, split into digit groups", () => {
    expect(x([[95,30,"UPI Ref No."],[95,30,"4567 8901 2345"],[95,30,"Paid to"],[95,30,"Shop One"]]).transaction_id?.value).toBe("456789012345");
  });
  it("failed beats success words", () => {
    expect(x([[95,30,"Payment failed"],[95,30,"Money debited will be refunded successfully"],[95,30,"Rs. 50"]]).status?.value).toBe("failed");
  });
  it("numeric date is read day/month and flagged when ambiguous", () => {
    const r = x([[95,30,"Paid to"],[95,30,"Shop One"],[95,30,"03/04/2026 10:00"],[95,30,"Rs. 10"]]);
    expect(r.paid_at).toMatchObject({ value: "2026-04-03T10:00", confidence: "medium" });
    expect(r.notes.join(" ")).toMatch(/day\/month/);
  });
  it("12-digit reference and phone-like numbers are never taken as the amount", () => {
    const r = x([[95,30,"Paid to"],[95,30,"Shop One"],[95,30,"123456789012"],[95,30,"Mobile 9876543210"],[95,40,"Rs. 75"]]);
    expect(r.amount?.value).toBe("75");
  });
  it("time with 24h clock and AM/PM both work", () => {
    expect(x([[95,30,"Paid to"],[95,30,"Shop"],[95,30,"15 Dec 2026, 12:05 am"],[95,30,"Rs. 5"]]).paid_at?.value).toBe("2026-12-15T00:05");
    expect(x([[95,30,"Paid to"],[95,30,"Shop"],[95,30,"2026-12-15 23:59:10"],[95,30,"Rs. 5"]]).paid_at?.value).toBe("2026-12-15T23:59");
  });
  it("invalid dates are rejected", () => {
    expect(x([[95,30,"Paid to"],[95,30,"Shop"],[95,30,"31/02/2026"],[95,30,"Rs. 5"]]).paid_at).toBeUndefined();
  });

  it("Google Pay receipt layout: recipient, sender UPI, amount, date/time and UPI reference", () => {
    const receipt = L([
      [98, 32, "Google Pay"],
      [98, 30, "To M R DAYANAND"],
      [98, 130, "₹9,500"],
      [98, 30, "house rent"],
      [98, 30, "Completed"],
      [98, 34, "1 Nov 2026, 8:43 pm"],
      [98, 28, "UPI transaction ID"],
      [98, 36, "630557535736"],
      [98, 30, "To: M R DAYANAND"],
      [98, 32, "mr-2@okhdfcbank"],
      [98, 32, "From: RAMANAPRASANTH GOVIN (Tamilnad Mercantile Bank)"],
      [98, 30, "hz-1@okaxis"],
      [98, 28, "Google transaction ID"],
      [98, 32, "CICAgPjZ48bJXQ"],
    ]);
    const r = extractPaymentDetails(receipt, { engine: "t" });
    expect(r.amount?.value).toBe("9500");
    expect(r.payee_name?.value).toBe("M R DAYANAND");
    expect(r.payee_upi_id?.value).toBe("mr-2@okhdfcbank");
    expect(r.payer_upi_id?.value).toBe("hz-1@okaxis");
    expect(r.transaction_id?.value).toBe("630557535736");
    expect(r.paid_at?.value).toBe("2026-11-01T20:43");
    expect(r.status?.value).toBe("success");
    expect(r.payment_app?.value).toBe("Google Pay");
    expect(r.source).toBe("gpay");
  });
});
