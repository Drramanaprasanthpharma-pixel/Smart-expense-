/**
 * Temporary "no sign-in screen" mode.
 *
 * What it does: a visitor is silently signed in as an anonymous Supabase user, so the app opens straight
 * into the dashboard. What it does NOT do: grant access to any business. An anonymous user is a real,
 * separate identity protected by Row Level Security; they see nothing until they create their own
 * business or redeem an owner's invitation code.
 *
 * It is disabled by default. Enable it explicitly with GUEST_MODE=true; otherwise normal login/registration pages are used.
 * Prerequisite: Supabase Dashboard > Authentication > Sign In / Providers > "Allow anonymous sign-ins".
 */
export const isGuestMode = () => process.env.GUEST_MODE === "true";

/** Only same-site relative paths are allowed as a post-login destination (no open redirects). */
export function safeNext(value: string | null | undefined, fallback = "/dashboard"): string {
  if (!value || !value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  return value;
}
