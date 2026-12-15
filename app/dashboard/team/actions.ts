"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

type R<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export async function createInviteAction(businessId: string, maxUses: number, ttlHours: number): Promise<R<{ code: string }>> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("create_invite", { p_business: businessId, p_max_uses: maxUses, p_ttl_hours: ttlHours });
  if (error) {
    if (/Only the business owner/.test(error.message)) return { ok: false, error: "Only the business owner can create invitations." };
    if (/team is full/i.test(error.message)) return { ok: false, error: "The team is full. Remove or replace a member before inviting someone new." };
    return { ok: false, error: "Could not create the invitation. Please try again." };
  }
  revalidatePath("/dashboard/team");
  return { ok: true, code: String(data) };
}

export async function revokeInviteAction(inviteId: string): Promise<R> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("revoke_invite", { p_invite: inviteId });
  if (error) return { ok: false, error: "Could not revoke that invitation." };
  revalidatePath("/dashboard/team");
  return { ok: true };
}

export async function renameMeAction(name: string): Promise<R> {
  const clean = name.trim().slice(0, 80);
  if (!clean) return { ok: false, error: "Enter your name." };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Your session ended. Reload the page." };
  const { error } = await supabase.from("profiles").update({ full_name: clean }).eq("id", user.id);
  if (error) return { ok: false, error: "Could not save your name." };
  revalidatePath("/dashboard", "layout");
  return { ok: true };
}

/** Turns the temporary guest identity into a permanent one (same user id, so memberships are kept). */
export async function linkEmailAction(email: string): Promise<R> {
  const clean = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean)) return { ok: false, error: "Enter a valid email address." };
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ email: clean });
  if (error) {
    if (/rate|limit|429/i.test(error.message)) return { ok: false, error: "Too many emails were requested. Wait a minute and try again." };
    return { ok: false, error: "Could not link that email. Check the address and try again." };
  }
  return { ok: true };
}
