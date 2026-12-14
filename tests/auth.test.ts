import { describe, it, expect, vi } from "vitest";
import { classifyAuthError } from "../lib/auth/errors";
import { signUpCore, signInCore, resendCore, resetRequestCore, updatePasswordCore, type AuthClient } from "../lib/auth/core";
import { secondsLeft, formatCountdown } from "../lib/auth/cooldown";

type Err = { status?: number; code?: string; message?: string } | null;
const ok = { data: {}, error: null as Err };
function fake(o: Partial<{ signUp: unknown; signIn: unknown; resend: unknown; reset: unknown; update: unknown }> = {}) {
  const c = {
    auth: {
      signUp: vi.fn().mockResolvedValue(o.signUp ?? { data: { user: { identities: [{}] } }, error: null }),
      signInWithPassword: vi.fn().mockResolvedValue(o.signIn ?? ok),
      resend: vi.fn().mockResolvedValue(o.resend ?? ok),
      resetPasswordForEmail: vi.fn().mockResolvedValue(o.reset ?? ok),
      updateUser: vi.fn().mockResolvedValue(o.update ?? ok),
    },
  };
  return c as unknown as AuthClient & typeof c;
}
const rl = { data: {}, error: { status: 429, code: "over_email_send_rate_limit", message: "email rate limit exceeded" } };
const signup = { email: "A@X.in", password: "longenough", name: "Asha", redirectTo: "https://app/auth/callback" };

describe("error classification", () => {
  it("treats code over_email_send_rate_limit as a long cooldown", () => {
    const f = classifyAuthError({ code: "over_email_send_rate_limit" });
    expect(f.kind).toBe("rate_limited");
    expect(f.retryAfter).toBe(300);
  });
  it("treats a bare HTTP 429 as rate limited", () => {
    expect(classifyAuthError({ status: 429, message: "x" })).toMatchObject({ kind: "rate_limited", retryAfter: 60 });
  });
  it("recognises unconfirmed email and bad credentials", () => {
    expect(classifyAuthError({ code: "email_not_confirmed" }).kind).toBe("email_not_confirmed");
    expect(classifyAuthError({ code: "invalid_credentials" }).kind).toBe("invalid_credentials");
  });
});

describe("registration", () => {
  it("signs up with a normalised email, redirect and name, and offers resend with a cooldown", async () => {
    const c = fake();
    const r = await signUpCore(c, signup);
    expect(c.auth.signUp).toHaveBeenCalledWith({ email: "a@x.in", password: "longenough", options: { emailRedirectTo: "https://app/auth/callback", data: { full_name: "Asha" } } });
    expect(r).toMatchObject({ status: "success", offerResend: true });
    expect(r.retryUntil! - Date.now()).toBeGreaterThan(55_000);
  });
  it("does not offer resend or reveal an existing account when identities is empty", async () => {
    const r = await signUpCore(fake({ signUp: { data: { user: { identities: [] } }, error: null } }), signup);
    expect(r.status).toBe("success");
    expect(r.offerResend).toBe(false);
    expect(r.message).toMatch(/if you already have an account/i);
  });
  it("returns a countdown on HTTP 429 instead of a raw error", async () => {
    const r = await signUpCore(fake({ signUp: rl }), signup);
    expect(r.status).toBe("rate_limited");
    expect(r.retryUntil! - Date.now()).toBeGreaterThan(290_000);
    expect(r.message).not.toMatch(/exceeded/i);
  });
  it("rejects bad input without calling Supabase", async () => {
    const c = fake();
    expect((await signUpCore(c, { ...signup, email: "nope" })).status).toBe("error");
    expect((await signUpCore(c, { ...signup, password: "short" })).status).toBe("error");
    expect(c.auth.signUp).not.toHaveBeenCalled();
  });
});

describe("login", () => {
  it("succeeds with valid credentials", async () => {
    expect((await signInCore(fake(), { email: "a@x.in", password: "pw" })).status).toBe("success");
  });
  it("offers resend when the email is not confirmed", async () => {
    const r = await signInCore(fake({ signIn: { data: {}, error: { code: "email_not_confirmed" } } }), { email: "a@x.in", password: "pw" });
    expect(r).toMatchObject({ status: "error", offerResend: true, email: "a@x.in" });
  });
  it("gives one generic message for wrong credentials", async () => {
    const r = await signInCore(fake({ signIn: { data: {}, error: { code: "invalid_credentials" } } }), { email: "a@x.in", password: "bad" });
    expect(r.message).toBe("Email or password is incorrect.");
  });
});

describe("resend confirmation", () => {
  it("resends a signup email and starts a new cooldown", async () => {
    const c = fake();
    const r = await resendCore(c, { email: "a@x.in", redirectTo: "https://app/auth/callback" });
    expect(c.auth.resend).toHaveBeenCalledWith({ type: "signup", email: "a@x.in", options: { emailRedirectTo: "https://app/auth/callback" } });
    expect(r.retryUntil! - Date.now()).toBeGreaterThan(55_000);
  });
  it("shows a countdown when rate limited", async () => {
    expect((await resendCore(fake({ resend: rl }), { email: "a@x.in", redirectTo: "r" })).status).toBe("rate_limited");
  });
});

describe("password reset", () => {
  it("uses a neutral message so it cannot reveal which emails have accounts", async () => {
    const c = fake();
    const r = await resetRequestCore(c, { email: "a@x.in", redirectTo: "https://app/auth/callback?next=/reset-password" });
    expect(c.auth.resetPasswordForEmail).toHaveBeenCalledWith("a@x.in", { redirectTo: "https://app/auth/callback?next=/reset-password" });
    expect(r.message).toMatch(/if an account exists/i);
  });
  it("handles rate limiting", async () => {
    expect((await resetRequestCore(fake({ reset: rl }), { email: "a@x.in", redirectTo: "r" })).status).toBe("rate_limited");
  });
  it("validates the new password", async () => {
    const c = fake();
    expect((await updatePasswordCore(c, { password: "short", confirm: "short" })).status).toBe("error");
    expect((await updatePasswordCore(c, { password: "longenough", confirm: "different1" })).message).toMatch(/do not match/);
    expect(c.auth.updateUser).not.toHaveBeenCalled();
    expect((await updatePasswordCore(c, { password: "longenough", confirm: "longenough" })).status).toBe("success");
  });
});

describe("countdown helpers", () => {
  it("counts down and clamps at zero", () => {
    expect(secondsLeft(61_000, 1_000)).toBe(60);
    expect(secondsLeft(1_000, 5_000)).toBe(0);
    expect(secondsLeft(undefined, 5_000)).toBe(0);
  });
  it("formats", () => { expect(formatCountdown(42)).toBe("42s"); expect(formatCountdown(125)).toBe("2:05"); });
});
