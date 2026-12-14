import { describe, it, expect } from "vitest";
import { hashPin, verifyPin, lockoutUntil } from "../lib/pin";

describe("pin", () => {
  it("verifies the right PIN and rejects the wrong one", () => {
    const h = hashPin("123456");
    expect(h).not.toContain("123456");
    expect(verifyPin("123456", h)).toBe(true);
    expect(verifyPin("654321", h)).toBe(false);
  });
  it("salts each hash", () => expect(hashPin("1234")).not.toBe(hashPin("1234")));
  it("rejects weak formats", () => expect(() => hashPin("12")).toThrow());
  it("locks out after 5 failures with growing delay", () => {
    const now = new Date("2026-12-14T00:00:00Z");
    expect(lockoutUntil(4, now)).toBeNull();
    expect(lockoutUntil(5, now)!.getTime() - now.getTime()).toBe(60_000);
    expect(lockoutUntil(7, now)!.getTime() - now.getTime()).toBe(4 * 60_000);
    expect(lockoutUntil(20, now)!.getTime() - now.getTime()).toBe(60 * 60_000);
  });
});
