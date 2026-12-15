"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

const reasons: Record<string, string> = {
  invalid_or_expired: "That code is not valid, has expired, or was already used. Ask the owner for a new one.",
  too_many_attempts: "Too many wrong attempts. Wait 15 minutes and try again.",
  team_full: "This team is already full. Ask the owner.",
  not_signed_in: "Please reload the page and try again.",
};

export async function joinAction(formData: FormData) {
  const code = String(formData.get("code") ?? "").trim().slice(0, 40);
  const name = String(formData.get("name") ?? "").trim().slice(0, 80);
  const back = (msg: string) => redirect(`/join?error=${encodeURIComponent(msg)}${code ? `&code=${encodeURIComponent(code)}` : ""}`);
  if (!name) back("Enter your name so your team can see who you are.");
  if (!code) back("Enter the invitation code.");
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("accept_invite", { p_code: code, p_name: name });
  if (error || !data) back("Could not use that code. Please try again.");
  const res = data as { ok: boolean; reason?: string };
  if (!res.ok) back(reasons[res.reason ?? ""] ?? "Could not use that code.");
  redirect("/dashboard");
}
