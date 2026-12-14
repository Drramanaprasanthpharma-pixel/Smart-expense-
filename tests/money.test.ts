import { describe, it, expect } from "vitest";
import { splitByBasisPoints, netBalances, suggestTransfers, toPaise } from "../lib/money";

describe("allocation", () => {
  it("splits 10,000 INR 60/40", () => {
    expect(splitByBasisPoints(toPaise(10000), { A: 6000, B: 4000 })).toEqual({ A: 600000, B: 400000 });
  });
  it("keeps the sum exact when it does not divide evenly", () => {
    const r = splitByBasisPoints(10001, { A: 3333, B: 3333, C: 3334 });
    expect(Object.values(r).reduce((a, b) => a + b, 0)).toBe(10001);
  });
  it("rejects allocations that do not total 100%", () => {
    expect(() => splitByBasisPoints(1000, { A: 5000, B: 4000 })).toThrow(/100%/);
  });
});

describe("balances and settlements", () => {
  const expense = { payments: { A: 1_000_000 }, allocations: { A: 600_000, B: 400_000 } };
  it("B owes A 4,000 when A pays 10,000 and bears 6,000", () => {
    const net = netBalances([expense], []);
    expect(net).toEqual({ A: 400_000, B: -400_000 });
    expect(suggestTransfers(net)).toEqual([{ from: "B", to: "A", amount: 400_000 }]);
  });
  it("a settlement clears the balance without creating an expense", () => {
    const net = netBalances([expense], [{ from: "B", to: "A", amount: 400_000 }]);
    expect(net.A).toBe(0);
    expect(net.B).toBe(0);
  });
  it("partial settlement leaves the remainder", () => {
    const net = netBalances([expense], [{ from: "B", to: "A", amount: 150_000 }]);
    expect(net).toEqual({ A: 250_000, B: -250_000 });
  });
  it("three partners net out to zero overall", () => {
    const e = { payments: { A: 300_000 }, allocations: { A: 100_000, B: 100_000, C: 100_000 } };
    const net = netBalances([e], []);
    expect(Object.values(net).reduce((a, b) => a + b, 0)).toBe(0);
    expect(suggestTransfers(net)).toHaveLength(2);
  });
});
