"use client";
import Link from "next/link";
import { useActionState, useEffect, useState } from "react";
import { secondsLeft, formatCountdown } from "@/lib/auth/cooldown";
import { idle, type AuthState } from "@/lib/auth/core";
import { resendAction, resetRequestAction, signInAction, signUpAction, updatePasswordAction } from "@/lib/auth/actions";

const field = "w-full rounded-lg border border-slate-300 bg-white px-3 py-3 text-base text-ink";
const primary = "rounded-lg bg-ledger px-4 py-3 font-medium text-white disabled:opacity-60";

/** Seconds remaining until `until`, ticking once a second. */
function useCountdown(until?: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [until]);
  return secondsLeft(until, now);
}

export function ResendConfirmation({ email, retryUntil, next = "/dashboard" }: { email: string; retryUntil?: number; next?: string }) {
  const [state, action, pending] = useActionState(resendAction, idle);
  const until = state.retryUntil ?? retryUntil;
  const left = useCountdown(until);
  return (
    <form action={action} className="mt-4 flex flex-col gap-2">
      <input type="hidden" name="email" value={email} />
      <input type="hidden" name="next" value={next} />
      <button className="rounded-lg border border-ledger px-4 py-3 font-medium text-ledger disabled:opacity-60" disabled={pending || left > 0}>
        {pending ? "Sending…" : left > 0 ? `Resend email in ${formatCountdown(left)}` : "Resend confirmation email"}
      </button>
      {state.status !== "idle" && state.message && <p role="status" className="text-sm text-slate-600">{state.message}</p>}
    </form>
  );
}

type Mode = "signin" | "signup" | "forgot" | "reset";
const actions = { signin: signInAction, signup: signUpAction, forgot: resetRequestAction, reset: updatePasswordAction };
const labels: Record<Mode, string> = { signin: "Sign in", signup: "Create account", forgot: "Send reset link", reset: "Save new password" };

export function AuthForm({ mode, notice, next = "/dashboard" }: { mode: Mode; notice?: string; next?: string }) {
  const [state, action, pending] = useActionState<AuthState, FormData>(actions[mode], idle);
  const left = useCountdown(state.retryUntil);
  const waiting = (state.status === "rate_limited" || (state.status === "success" && mode === "forgot")) && left > 0;
  const showForm = !(state.status === "success" && mode === "signup");
  return (
    <div className="flex flex-col gap-4">
      {notice && state.status === "idle" && <p role="alert" className="rounded-lg bg-amber-100 p-3 text-sm text-amber-900">{notice}</p>}
      {state.message && (
        <p role={state.status === "success" ? "status" : "alert"}
           className={`rounded-lg p-3 text-sm ${state.status === "success" ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-900"}`}>
          {state.message}{state.status === "rate_limited" && left > 0 && ` Try again in ${formatCountdown(left)}.`}
        </p>
      )}
      {showForm && (
        <form action={action} className="flex flex-col gap-3">
          {mode === "signup" && <input className={field} name="name" placeholder="Full name" autoComplete="name" required />}
          {(mode === "signin" || mode === "signup") && <input type="hidden" name="next" value={next} />}
          {mode !== "reset" && <input className={field} name="email" type="email" placeholder="Email" required autoComplete="email" defaultValue={state.email} />}
          {(mode === "signin" || mode === "signup") && (
            <input className={field} name="password" type="password" placeholder="Password" required minLength={mode === "signup" ? 8 : undefined} autoComplete={mode === "signup" ? "new-password" : "current-password"} />
          )}
          {mode === "reset" && (<>
            <input className={field} name="password" type="password" placeholder="New password (8+ characters)" required minLength={8} autoComplete="new-password" />
            <input className={field} name="confirm" type="password" placeholder="Confirm new password" required minLength={8} autoComplete="new-password" />
          </>)}
          <button className={primary} disabled={pending || waiting}>
            {pending ? "Please wait…" : waiting ? `Wait ${formatCountdown(left)}` : labels[mode]}
          </button>
        </form>
      )}
      {state.offerResend && state.email && <ResendConfirmation email={state.email} retryUntil={state.retryUntil} next={next} />}
      <nav className="flex flex-wrap gap-4 text-sm text-ledger">
        {mode !== "signin" && <Link href={mode === "signup" && next !== "/dashboard" ? `/login?next=${encodeURIComponent(next)}` : "/login"}>Sign in</Link>}
        {mode !== "signup" && mode !== "reset" && <Link href={next !== "/dashboard" ? `/signup?next=${encodeURIComponent(next)}` : "/signup"}>Create account</Link>}
        {mode !== "forgot" && mode !== "reset" && <Link href="/forgot-password">Forgot password?</Link>}
      </nav>
    </div>
  );
}
