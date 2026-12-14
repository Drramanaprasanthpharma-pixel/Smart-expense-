import { describe, it, expect } from "vitest";
import { validateSplit, ownershipAt } from "../lib/ownership";

describe("ownership", () => {
  it("accepts a split that totals 100%", () => expect(() => validateSplit({ A: 5000, B: 5000 })).not.toThrow());
  it("rejects a split that does not total 100%", () => expect(() => validateSplit({ A: 5000, B: 4000 })).toThrow(/100%/));
  it("returns the split in force on a date, effectiveTo exclusive", () => {
    const periods = [
      { memberId: "A", bps: 5000, effectiveFrom: "2026-01-01", effectiveTo: "2026-07-01" },
      { memberId: "B", bps: 5000, effectiveFrom: "2026-01-01", effectiveTo: "2026-07-01" },
      { memberId: "A", bps: 7000, effectiveFrom: "2026-07-01", effectiveTo: null },
      { memberId: "B", bps: 3000, effectiveFrom: "2026-07-01", effectiveTo: null },
    ];
    expect(ownershipAt(periods, "2026-06-30")).toEqual({ A: 5000, B: 5000 });
    expect(ownershipAt(periods, "2026-07-01")).toEqual({ A: 7000, B: 3000 });
  });
});
