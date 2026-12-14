import { classifyAuthError, DEFAULT_COOLDOWN_SECONDS, type AuthErrorLike } from "./errors";

export interface AuthState {
  status: "idle" | "success" | "error" | "rate_limited";
  message?: string;
  email?: string;
  /** Epoch ms until which another email may be requested. */
  retryUntil?: number;
  /** Show the "resend confirmation" option. */
  offerResend?: boolean;
}
export const idle: AuthState = { status: "idle" };

type Res<T = unknown> = Promise<{ data: T; error: AuthErrorLike | null }>;
/** The slice of the Supabase auth client these flows use. Lets tests pass a fake. */
export interface AuthClient {
  auth: {
    signUp(a: { email: string; password: string; options?: { emailRedirectTo?: string; data?: Record<string, string> } }): Res<{ user: { identities?: unknown[] } | null }>;
    signInWithPassword(a: { email: string; password: string }): Res;
    resend(a: { type: "signup"; email: string; options?: { emailRedirectTo?: string } }): Res;
    resetPasswordForEmail(email: string, o?: { redirectTo?: string }): Res;
    updateUser(a: { password: string }): Res;
  };
}

export const validEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
const fail = (message: string): AuthState => ({ status: "error", message });
const now = () => Date.now();

function fromError(e: AuthErrorLike, email?: string): AuthState {
  const f = classifyAuthError(e);
  if (f.kind === "rate_limited") {
    return { status: "rate_limited", message: f.message, email, retryUntil: now() + (f.retryAfter ?? DEFAULT_COOLDOWN_SECONDS) * 1000 };
  }
  return { status: "error", message: f.message, email, offerResend: f.kind === "email_not_confirmed" };
}

export async function signUpCore(c: AuthClient, i: { email: string; password: string; name: string; redirectTo: string }): Promise<AuthState> {
  const email = i.email.trim().toLowerCase();
  if (!validEmail(email)) return fail("Enter a valid email address.");
  if (i.password.length < 8) return fail("Password must be at least 8 characters.");
  const { data, error } = await c.auth.signUp({ email, password: i.password, options: { emailRedirectTo: i.redirectTo, data: { full_name: i.name.trim() } } });
  if (error) return fromError(error, email);
  // With confirmation on, Supabase answers an already-registered address with no error and an
  // empty identities list. It creates no second account and sends no confirmation email.
  // We show the same neutral text in both cases so the form cannot be used to probe for accounts.
  const existing = data?.user?.identities?.length === 0;
  return {
    status: "success", email, offerResend: !existing, retryUntil: now() + DEFAULT_COOLDOWN_SECONDS * 1000,
    message: "Check your email for a confirmation link. If you already have an account with this address, sign in or reset your password instead.",
  };
}

export async function signInCore(c: AuthClient, i: { email: string; password: string }): Promise<AuthState> {
  const email = i.email.trim().toLowerCase();
  if (!validEmail(email) || !i.password) return fail("Enter your email and password.");
  const { error } = await c.auth.signInWithPassword({ email, password: i.password });
  return error ? fromError(error, email) : { status: "success", email };
}

export async function resendCore(c: AuthClient, i: { email: string; redirectTo: string }): Promise<AuthState> {
  const email = i.email.trim().toLowerCase();
  if (!validEmail(email)) return fail("Enter a valid email address.");
  const { error } = await c.auth.resend({ type: "signup", email, options: { emailRedirectTo: i.redirectTo } });
  if (error) return fromError(error, email);
  return { status: "success", email, offerResend: true, retryUntil: now() + DEFAULT_COOLDOWN_SECONDS * 1000, message: "Confirmation email sent again. It can take a minute to arrive. Check spam too." };
}

export async function resetRequestCore(c: AuthClient, i: { email: string; redirectTo: string }): Promise<AuthState> {
  const email = i.email.trim().toLowerCase();
  if (!validEmail(email)) return fail("Enter a valid email address.");
  const { error } = await c.auth.resetPasswordForEmail(email, { redirectTo: i.redirectTo });
  if (error) return fromError(error, email);
  return { status: "success", email, retryUntil: now() + DEFAULT_COOLDOWN_SECONDS * 1000, message: "If an account exists for that email, we sent a reset link." };
}

export async function updatePasswordCore(c: AuthClient, i: { password: string; confirm: string }): Promise<AuthState> {
  if (i.password.length < 8) return fail("Password must be at least 8 characters.");
  if (i.password !== i.confirm) return fail("Passwords do not match.");
  const { error } = await c.auth.updateUser({ password: i.password });
  return error ? fromError(error) : { status: "success" };
}
