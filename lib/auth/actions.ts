"use server";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { secondsLeft } from "./cooldown";
import { resendCore, resetRequestCore, signInCore, signUpCore, updatePasswordCore, type AuthClient, type AuthState } from "./core";

const COOKIE = "sbf_mail_cooldown";

async function siteUrl(): Promise<string> {
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, "");
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
  const h = await headers();
  return `${h.get("x-forwarded-proto") ?? "https"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
}
const client = async () => (await createClient()) as unknown as AuthClient;
const str = (f: FormData, k: string) => String(f.get(k) ?? "");

/** One shared cooldown for every action that sends an email, so repeat clicks never reach Supabase. */
async function blocked(): Promise<AuthState | null> {
  const until = Number((await cookies()).get(COOKIE)?.value ?? 0);
  if (secondsLeft(until, Date.now()) === 0) return null;
  return { status: "rate_limited", retryUntil: until, message: "Please wait before requesting another email." };
}
async function arm(s: AuthState): Promise<AuthState> {
  if (s.retryUntil) {
    const seconds = secondsLeft(s.retryUntil, Date.now());
    (await cookies()).set(COOKIE, String(s.retryUntil), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: seconds, path: "/" });
  }
  return s;
}

export async function signUpAction(_: AuthState, f: FormData): Promise<AuthState> {
  const b = await blocked(); if (b) return b;
  const url = await siteUrl();
  const requestedNext = str(f, "next");
  const safeNext = requestedNext.startsWith("/") && !requestedNext.startsWith("//") ? requestedNext : "/dashboard";
  return arm(await signUpCore(await client(), { email: str(f, "email"), password: str(f, "password"), name: str(f, "name"), redirectTo: `${url}/auth/callback?next=${encodeURIComponent(safeNext)}` }));
}
export async function resendAction(_: AuthState, f: FormData): Promise<AuthState> {
  const b = await blocked(); if (b) return { ...b, email: str(f, "email"), offerResend: true };
  const url = await siteUrl();
  const requestedNext = str(f, "next");
  const safeNext = requestedNext.startsWith("/") && !requestedNext.startsWith("//") ? requestedNext : "/dashboard";
  return arm(await resendCore(await client(), { email: str(f, "email"), redirectTo: `${url}/auth/callback?next=${encodeURIComponent(safeNext)}` }));
}
export async function resetRequestAction(_: AuthState, f: FormData): Promise<AuthState> {
  const b = await blocked(); if (b) return b;
  const url = await siteUrl();
  return arm(await resetRequestCore(await client(), { email: str(f, "email"), redirectTo: `${url}/auth/callback?next=/reset-password` }));
}
export async function signInAction(_: AuthState, f: FormData): Promise<AuthState> {
  const r = await signInCore(await client(), { email: str(f, "email"), password: str(f, "password") });
  if (r.status === "success") {
    const requestedNext = str(f, "next");
    const safeNext = requestedNext.startsWith("/") && !requestedNext.startsWith("//") ? requestedNext : "/dashboard";
    redirect(safeNext);
  }
  return r.status === "rate_limited" ? arm(r) : r;
}
export async function updatePasswordAction(_: AuthState, f: FormData): Promise<AuthState> {
  const r = await updatePasswordCore(await client(), { password: str(f, "password"), confirm: str(f, "confirm") });
  if (r.status === "success") redirect("/dashboard");
  return r;
}
