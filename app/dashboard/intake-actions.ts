"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";

const allowedTypes = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"]);
const sourceTypes = new Set(["upi_screenshot", "bank_transfer", "invoice", "cash_receipt"]);

export async function uploadExpenseEvidence(formData: FormData) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Please sign in again.");

  const file = formData.get("evidence");
  const businessId = String(formData.get("businessId") ?? "");
  const sourceType = String(formData.get("sourceType") ?? "");
  if (!(file instanceof File) || !file.size) throw new Error("Choose a screenshot, bill or receipt.");
  if (!allowedTypes.has(file.type)) throw new Error("Use a JPG, PNG, WEBP or PDF file.");
  if (file.size > 10 * 1024 * 1024) throw new Error("File must be 10 MB or smaller.");
  if (!sourceTypes.has(sourceType)) throw new Error("Choose a supported evidence type.");

  const { data: member } = await supabase.from("business_members")
    .select("id").eq("business_id", businessId).eq("user_id", user.id).eq("is_active", true).maybeSingle();
  if (!member) throw new Error("You are not an active member of this business.");

  const extension = file.name.split(".").pop()?.toLowerCase() || "bin";
  const path = `${businessId}/intake/${crypto.randomUUID()}.${extension}`;
  const { error: storageError } = await supabase.storage.from("screenshots").upload(path, file, {
    contentType: file.type, upsert: false,
  });
  if (storageError) throw new Error("Upload failed. Please try again.");

  const { error: insertError } = await supabase.from("expense_intakes").insert({
    business_id: businessId, uploaded_by: user.id, source_type: sourceType,
    storage_path: path, original_filename: file.name, mime_type: file.type, file_size: file.size,
    ai_status: process.env.OPENAI_API_KEY ? "pending" : "not_configured",
    ai_notes: process.env.OPENAI_API_KEY
      ? "AI extraction is not connected to this intake yet. Please review the document manually."
      : "AI extraction is not configured yet. Your document is safely stored for manual review.",
  });
  if (insertError) {
    await supabase.storage.from("screenshots").remove([path]);
    throw new Error("Could not save the review item. Please try again.");
  }

  revalidatePath("/dashboard");
}
