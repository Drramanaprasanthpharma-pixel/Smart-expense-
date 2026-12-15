"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export async function createBusinessAction(formData: FormData) {
  const name = String(formData.get("businessName") ?? "").trim();

  if (!name || name.length > 100) {
    redirect("/dashboard?error=" + encodeURIComponent("Enter a business name between 1 and 100 characters."));
  }

  const supabase = await createClient();
  const { data: { user }, error: userError } = await supabase.auth.getUser();

  if (userError || !user) {
    redirect("/login");
  }

  // The database function creates a workspace and adds the signed-in user as
  // its first equal partner in one transaction.
  const { error } = await supabase.rpc("create_business", { p_name: name });

  if (error) {
    redirect("/dashboard?error=" + encodeURIComponent("We couldn't create your business. Please try again."));
  }

  revalidatePath("/dashboard");
  redirect("/dashboard");
}
