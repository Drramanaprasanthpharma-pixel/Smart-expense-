// Real OCR on synthetic screenshots. Opt-in (slower, ~15s):  npm run test:ocr
import { describe, expect, it, beforeAll, afterAll } from "vitest";
import path from "node:path";
import { createWorker, type Worker } from "tesseract.js";
import { extractPaymentDetails } from "../lib/ocr/extract";

const run = process.env.RUN_OCR_E2E ? describe : describe.skip;
const dir = path.resolve(__dirname, "fixtures");
let worker: Worker;

async function read(name: string) {
  const { data } = await worker.recognize(path.join(dir, name));
  return extractPaymentDetails((data.lines ?? []).map(l => ({ text: l.text, confidence: l.confidence, height: l.bbox.y1 - l.bbox.y0 })), { engine: "tesseract.js" });
}

run("real Tesseract + parser on fixture screenshots", () => {
  beforeAll(async () => {
    worker = await createWorker("eng", 1, { langPath: path.resolve("node_modules/@tesseract.js-data/eng/4.0.0_best_int"), gzip: true, cachePath: "/tmp/tcache" });
    await worker.setParameters({ tessedit_pageseg_mode: "4" as never, preserve_interword_spaces: "1" });
  }, 60_000);
  afterAll(async () => { await worker?.terminate(); });

  it("Google Pay screenshot", async () => {
    const r = await read("gpay_light.png");
    expect([r.amount?.value, r.payee_name?.value, r.payee_upi_id?.value, r.payer_upi_id?.value, r.transaction_id?.value, r.paid_at?.value, r.status?.value, r.source])
      .toEqual(["5000", "ABC MEDICAL SUPPLIERS", "abc@okaxis", "priya.r@oksbi", "123456789012", "2026-12-15T15:45", "success", "gpay"]);
  });
  it("PhonePe dark screenshot", async () => {
    const r = await read("phonepe_dark.png");
    expect([r.amount?.value, r.payee_name?.value, r.payee_upi_id?.value, r.transaction_id?.value, r.status?.value, r.source])
      .toEqual(["12450.50", "Sri Murugan Traders", "murugan.traders@ybl", "612345678901", "success", "phonepe"]);
  });
  it("Paytm pending screenshot", async () => {
    const r = await read("paytm_pending.png");
    expect([r.amount?.value, r.payee_name?.value, r.transaction_id?.value, r.paid_at?.value, r.status?.value]).toEqual(["899.00", "Anand Stationery", "698765432109", "2026-12-16T11:20", "pending"]);
  });
  it("Bank NEFT transfer", async () => {
    const r = await read("bank_neft.png");
    expect([r.amount?.value, r.payee_name?.value, r.transaction_id?.value, r.status?.value, r.document_type]).toEqual(["25000.00", "Rajan Wholesale Pharma", "SBIN426123456789", "success", "bank_transfer"]);
  });
  it("Paper receipt: total found, nothing invented", async () => {
    const r = await read("receipt_cash.png");
    expect(r.amount?.value).toBe("750.00");
    expect([r.payee_upi_id, r.transaction_id, r.status]).toEqual([undefined, undefined, undefined]);
  });
  it("Screenshot with missing fields", async () => {
    const r = await read("missing_fields.png");
    expect(r.amount?.value).toBe("300");
    expect([r.payee_name, r.transaction_id, r.paid_at, r.status]).toEqual([undefined, undefined, undefined, undefined]);
  });
  it("Unreadable image is reported, not guessed", async () => {
    const r = await read("unreadable.png");
    expect(r.readable).toBe(false);
    expect(r.amount).toBeUndefined();
  });
});
