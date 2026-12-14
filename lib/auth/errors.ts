/** Maps Supabase Auth errors to messages and cooldowns the UI can act on. */
export interface AuthErrorLike { status?: number; code?: string; message?: string }

export type AuthFailureKind =
  | "rate_limited" | "email_not_confirmed" | "invalid_credentials" | "weak_password" | "other";

export interface AuthFailure { kind: AuthFailureKind; message: string; retryAfter?: number }

export const DEFAULT_COOLDOWN_SECONDS = 60;
/** Hourly email caps do not clear in a minute, so wait longer before offering another try. */
export const EMAIL_LIMIT_COOLDOWN_SECONDS = 300;

export function classifyAuthError(e: AuthErrorLike): AuthFailure {
  const code = e.code ?? "";
  const msg = (e.message ?? "").toLowerCase();

  if (code === "over_email_send_rate_limit" || (e.status === 429 && msg.includes("email"))) {
    return {
      kind: "rate_limited",
      retryAfter: EMAIL_LIMIT_COOLDOWN_SECONDS,
      message: "We have sent the maximum number of emails for now. Please wait a few minutes before trying again.",
    };
  }
  if (e.status === 429 || code === "over_request_rate_limit" || msg.includes("rate limit")) {
    return {
      kind: "rate_limited",
      retryAfter: DEFAULT_COOLDOWN_SECONDS,
      message: "Too many attempts. Please wait a minute and try again.",
    };
  }
  if (code === "email_not_confirmed" || msg.includes("email not confirmed")) {
    return { kind: "email_not_confirmed", message: "Confirm your email first. Check your inbox for the confirmation link." };
  }
  if (code === "invalid_credentials" || msg.includes("invalid login credentials")) {
    return { kind: "invalid_credentials", message: "Email or password is incorrect." };
  }
  if (code === "weak_password") {
    return { kind: "weak_password", message: "Choose a stronger password with at least 8 characters." };
  }
  return { kind: "other", message: "Something went wrong. Please try again." };
}
