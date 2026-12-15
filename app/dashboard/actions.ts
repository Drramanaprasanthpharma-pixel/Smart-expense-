"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export async function createBusinessAction(formData: FormData) {
  const name = String(formData.get("businessName") ?? "").trim();
  const yourName = String(formData.get("yourName") ?? "").trim();

  if (!name || name.length > 100) redirect("/dashboard?error=" + encodeURIComponent("Enter a business name between 1 and 100 characters."));
  if (!yourName || yourName.length > 80) redirect("/dashboard?error=" + encodeURIComponent("Enter your name (up to 80 characters) so your team can see who did what."));

  const supabase = await createClient();
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) redirect("/dashboard");

  // Name first: it is what appears as "uploaded by" / "approved by".
  await supabase.from("profiles").update({ full_name: yourName }).eq("id", user.id);
  // The database function uses auth.uid() to create the business and make the caller its owner in one transaction.
  const { error } = await supabase.rpc("create_business", { p_name: name });
  if (error) redirect("/dashboard?error=" + encodeURIComponent("We couldn't create your business. Please try again."));

  revalidatePath("/dashboard");
  redirect("/dashboard");
}
