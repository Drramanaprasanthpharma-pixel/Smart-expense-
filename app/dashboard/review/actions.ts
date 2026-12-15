"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { buildApprovalPayload, friendlyDbError, type ApprovalInput } from "@/lib/review";

export type ActionResult = { ok: false; error: string };

export async function approveIntakeAction(intakeId: string, input: ApprovalInput): Promise<ActionResult> {
  if (!/^[0-9a-f-]{36}$/i.test(intakeId)) return { ok: false, error: "That upload could not be found." };
  const built = buildApprovalPayload(input);
  if ("error" in built) return { ok: false, error: built.error };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Your session ended. Reload the page and try again." };
  // One database transaction: expense, split, payment, journal, receipt and approval all succeed or none do.
  const { error } = await supabase.rpc("approve_intake", { p_intake: intakeId, p: built.payload });
  if (error) return { ok: false, error: friendlyDbError(error.message) };
  revalidatePath("/dashboard");
  redirect("/dashboard?recorded=1");
}

export async function rejectIntakeAction(intakeId: string, reason: string): Promise<ActionResult> {
  if (!/^[0-9a-f-]{36}$/i.test(intakeId)) return { ok: false, error: "That upload could not be found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("reject_intake", { p_intake: intakeId, p_reason: reason.slice(0, 300) });
  if (error) return { ok: false, error: friendlyDbError(error.message) };
  revalidatePath("/dashboard");
  redirect("/dashboard?rejected=1");
}
