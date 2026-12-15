"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

const sources = new Set(["gpay", "phonepe", "paytm", "whatsapp", "bank", "cash", "manual", "unknown"]);

function amountFrom(value: FormDataEntryValue | null) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 99_999_999_999.99) {
    throw new Error("Enter a valid positive amount.");
  }
  return Math.round(amount * 100) / 100;
}

async function authorizedBusiness(businessId: string) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) throw new Error("Please sign in again.");

  const { data: member, error } = await supabase.from("business_members")
    .select("id")
    .eq("business_id", businessId)
    .eq("user_id", user.id)
    .eq("is_active", true)
    .maybeSingle();
  if (error || !member) throw new Error("You are not an active member of this business.");
  return { supabase, memberId: member.id, userId: user.id };
}

async function equalAllocations(supabase: Awaited<ReturnType<typeof createClient>>, businessId: string) {
  const { data, error } = await supabase.from("business_members")
    .select("id")
    .eq("business_id", businessId)
    .eq("is_active", true);
  if (error || !data?.length) throw new Error("Could not load active business partners.");
  const percent = 100 / data.length;
  return data.map(member => ({ member_id: member.id, percent }));
}

export async function recordExpenseAction(formData: FormData) {
  const businessId = String(formData.get("businessId") ?? "");
  const description = String(formData.get("description") ?? "").trim();
  const expenseDate = String(formData.get("expenseDate") ?? "");
  const notes = String(formData.get("notes") ?? "").trim();
  const amount = amountFrom(formData.get("amount"));
  if (!description || description.length > 240) throw new Error("Enter a description up to 240 characters.");
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(expenseDate)) throw new Error("Choose a valid expense date.");

  const { supabase, memberId } = await authorizedBusiness(businessId);
  const allocations = await equalAllocations(supabase, businessId);
  const { error } = await supabase.rpc("save_expense", {
    p_business: businessId,
    p: {
      payer_member_id: memberId,
      amount,
      description,
      expense_date: expenseDate,
      notes: notes || null,
      allocations,
    },
  });
  if (error) throw new Error(error.message.includes("duplicate")
    ? "This expense was already recorded."
    : "The expense could not be saved. Please try again.");
  revalidatePath("/dashboard");
  return { message: "Expense recorded and added to your totals." };
}

export async function sendPaymentAction(formData: FormData) {
  const businessId = String(formData.get("businessId") ?? "");
  const description = String(formData.get("description") ?? "").trim();
  const payeeName = String(formData.get("payeeName") ?? "").trim();
  const referenceId = String(formData.get("referenceId") ?? "").trim();
  const upiId = String(formData.get("upiId") ?? "").trim();
  const source = String(formData.get("source") ?? "unknown");
  const occurredAt = String(formData.get("occurredAt") ?? "");
  const amount = amountFrom(formData.get("amount"));
  if (!description || description.length > 240) throw new Error("Enter a payment description.");
  if (!payeeName || payeeName.length > 120) throw new Error("Enter the recipient name.");
  if (!sources.has(source)) throw new Error("Choose a valid payment source.");
  if (!referenceId || referenceId.length > 80) throw new Error("Enter a transaction ID or UTR.");
  if (!occurredAt) throw new Error("Choose the payment date and time.");

  const { supabase, memberId } = await authorizedBusiness(businessId);
  const allocations = await equalAllocations(supabase, businessId);
  const occurred = new Date(occurredAt);
  if (Number.isNaN(occurred.getTime())) throw new Error("Choose a valid payment date and time.");

  const { error } = await supabase.rpc("save_expense", {
    p_business: businessId,
    p: {
      payer_member_id: memberId,
      amount,
      description,
      expense_date: occurred.toISOString().slice(0, 10),
      notes: "Confirmed outgoing payment",
      allocations,
      transaction: {
        source,
        reference_id: referenceId,
        occurred_at: occurred.toISOString(),
        status: "success",
        evidence_level: "verified",
        payee_name: payeeName,
        upi_id: upiId || null,
      },
    },
  });
  if (error) {
    if (error.code === "23505" || error.message.includes("duplicate")) {
      throw new Error("A payment with this transaction ID was already recorded.");
    }
    throw new Error("The payment could not be saved. Please try again.");
  }
  revalidatePath("/dashboard");
  return { message: "Payment recorded as successful and added to Recorded Expenses." };
}

export async function confirmIntakeAction(formData: FormData) {
  const businessId = String(formData.get("businessId") ?? "");
  const intakeId = String(formData.get("intakeId") ?? "");
  const storagePath = String(formData.get("storagePath") ?? "");
  const amount = amountFrom(formData.get("amount"));
  const transactionDate = String(formData.get("transactionDate") ?? "");
  const transactionDatetime = String(formData.get("transactionDatetime") ?? "");
  const description = String(formData.get("description") ?? "").trim();
  const status = String(formData.get("status") ?? "");
  if (!intakeId || !storagePath) throw new Error("This review is no longer available.");
  if (!description || description.length > 240) throw new Error("Enter a description.");
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(transactionDate)) throw new Error("Choose a valid transaction date.");
  if (status !== "success") throw new Error("Only a confirmed successful payment can be recorded.");

  const { supabase, userId } = await authorizedBusiness(businessId);
  const reviewed = {
    amount,
    transaction_date: transactionDate,
    transaction_datetime: transactionDatetime ? new Date(transactionDatetime).toISOString() : null,
    description,
    notes: String(formData.get("notes") ?? "").trim() || null,
    status,
    source: String(formData.get("source") ?? "unknown"),
    sender_name: String(formData.get("senderName") ?? "").trim() || null,
    receiver_name: String(formData.get("receiverName") ?? "").trim() || null,
    upi_id: String(formData.get("upiId") ?? "").trim() || null,
    transaction_id: String(formData.get("transactionId") ?? "").trim() || null,
    bank_or_app: String(formData.get("bankOrApp") ?? "").trim() || null,
  };
  const { error } = await supabase.rpc("approve_expense_intake", {
    p_intake: intakeId,
    p_reviewed: reviewed,
  });
  if (error) {
    if (error.code === "23505") throw new Error("This transaction or screenshot was already recorded.");
    throw new Error(error.message || "The confirmed transaction could not be saved.");
  }

  const { error: deleteError } = await supabase.storage.from("screenshots").remove([storagePath]);
  const { error: auditError } = await supabase.from("expense_intake_audit").insert({
    intake_id: intakeId,
    business_id: businessId,
    actor: userId,
    action: "approved",
    payload: reviewed,
  });
  revalidatePath("/dashboard");
  if (auditError) console.error("Could not record intake approval audit:", auditError.message);
  return {
    message: deleteError
      ? `Transaction saved. The screenshot could not be deleted automatically; it remains available for cleanup.${auditError ? " Audit logging also failed." : ""}`
      : `Transaction saved and the uploaded screenshot was deleted.${auditError ? " Audit logging failed." : ""}`,
  };
}

export async function rejectIntakeAction(formData: FormData) {
  const businessId = String(formData.get("businessId") ?? "");
  const intakeId = String(formData.get("intakeId") ?? "");
  const storagePath = String(formData.get("storagePath") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!intakeId || !storagePath) throw new Error("This review is no longer available.");

  const { supabase, userId } = await authorizedBusiness(businessId);
  const { error } = await supabase.rpc("reject_expense_intake", {
    p_intake: intakeId,
    p_reason: reason || "Rejected after manual review",
  });
  if (error) throw new Error(error.message || "The review could not be rejected.");
  const { error: deleteError } = await supabase.storage.from("screenshots").remove([storagePath]);
  const { error: auditError } = await supabase.from("expense_intake_audit").insert({
    intake_id: intakeId,
    business_id: businessId,
    actor: userId,
    action: "rejected",
    payload: { reason: reason || "Rejected after manual review" },
  });
  revalidatePath("/dashboard");
  if (auditError) console.error("Could not record intake rejection audit:", auditError.message);
  return {
    message: deleteError
      ? `Review rejected. The screenshot could not be deleted automatically.${auditError ? " Audit logging also failed." : ""}`
      : `Review rejected and the uploaded screenshot was deleted.${auditError ? " Audit logging failed." : ""}`,
  };
}
