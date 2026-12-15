import { describe, expect, it } from "vitest";
import { buildApprovalPayload, defaultSplit, equalSplit, friendlyDbError, normalizeExtracted, type ApprovalInput } from "../lib/review";

const ok: ApprovalInput = { amount: "5,000", payeeName: "ABC", payeeUpi: "abc@okaxis", payerUpi: "me@oksbi", transactionId: "123456789012", date: "2026-12-15", time: "15:45",
  status: "success", paymentApp: "Google Pay", description: "Stock", notes: "", payerMemberId: "m1", source: "gpay",
  split: [{ member_id: "m1", percent: 50 }, { member_id: "m2", percent: 50 }] };
const now = new Date("2026-12-15T12:00:00Z");

describe("equal split", () => {
  it("always totals exactly 100", () => {
    for (const n of [1, 2, 3, 4, 6, 7]) expect(Math.round(equalSplit(Array.from({ length: n }, (_, i) => "m" + i)).reduce((s, r) => s + r.percent, 0) * 100) / 100).toBe(100);
    expect(equalSplit(["a", "b", "c"]).map(r => r.percent)).toEqual([33.33, 33.33, 33.34]);
  });
});
describe("default split", () => {
  it("uses ownership percentages when they total 100 for active partners", () => {
    expect(defaultSplit(["a", "b"], [{ member_id: "a", percent: "60" }, { member_id: "b", percent: 40 }])).toEqual([{ member_id: "a", percent: 60 }, { member_id: "b", percent: 40 }]);
  });
  it("falls back to equal when ownership is missing or incomplete", () => {
    expect(defaultSplit(["a", "b"], [])).toEqual([{ member_id: "a", percent: 50 }, { member_id: "b", percent: 50 }]);
    expect(defaultSplit(["a", "b", "c"], [{ member_id: "a", percent: 60 }, { member_id: "b", percent: 30 }]).length).toBe(3);
  });
});
describe("buildApprovalPayload", () => {
  it("builds the database payload with IST time", () => {
    const r = buildApprovalPayload(ok, now) as { payload: { amount: number; transaction: Record<string, unknown> } };
    expect(r.payload.amount).toBe(5000);
    expect(r.payload.transaction.occurred_at).toBe("2026-12-15T15:45:00+05:30");
    expect(r.payload.transaction.reference_id).toBe("123456789012");
  });
  const bad = (patch: Partial<ApprovalInput>) => (buildApprovalPayload({ ...ok, ...patch }, now) as { error: string }).error;
  it("rejects bad input with a plain message", () => {
    expect(bad({ amount: "abc" })).toMatch(/amount/i);
    expect(bad({ amount: "0" })).toMatch(/amount/i);
    expect(bad({ amount: "10.555" })).toMatch(/amount/i);
    expect(bad({ date: "" })).toMatch(/date/i);
    expect(bad({ date: "2026-02-31" })).toMatch(/real date/i);
    expect(bad({ date: "2027-03-01" })).toMatch(/future/i);
    expect(bad({ time: "25:00" })).toMatch(/time/i);
    expect(bad({ status: "pending" })).toMatch(/successful/i);
    expect(bad({ status: "" })).toMatch(/successful/i);
    expect(bad({ payeeUpi: "not a upi" })).toMatch(/UPI/);
    expect(bad({ description: "  " })).toMatch(/description/i);
    expect(bad({ split: [{ member_id: "m1", percent: 60 }, { member_id: "m2", percent: 30 }] })).toMatch(/90%/);
  });
  it("allows a missing time and missing reference (stored as null, never guessed)", () => {
    const r = buildApprovalPayload({ ...ok, time: "", transactionId: "" }, now) as { payload: { amount: number; transaction: Record<string, unknown> } };
    expect(r.payload.transaction.occurred_at).toBeNull(); expect(r.payload.transaction.reference_id).toBeNull();
  });
});
describe("legacy rows and errors", () => {
  it("turns old candidate lists into low-confidence suggestions", () => {
    const r = normalizeExtracted({ amount_candidates: ["5000"], date_candidates: ["15/12/2026"], upi_ids: ["a@okaxis"], reference_candidates: ["123456789012"], notes: ["x"] })!;
    expect(r.amount).toEqual({ value: "5000", confidence: "low" }); expect(r.paid_at?.value).toBe("2026-12-15"); expect(r.payee_upi_id?.value).toBe("a@okaxis");
  });
  it("maps database errors to plain language", () => {
    expect(friendlyDbError('duplicate key value violates unique constraint "transactions_ref_uniq"')).toMatch(/already recorded/);
    expect(friendlyDbError("This upload was already approved")).toMatch(/already approved/);
    expect(friendlyDbError("weird internal failure")).toMatch(/Nothing was recorded/);
  });
});
