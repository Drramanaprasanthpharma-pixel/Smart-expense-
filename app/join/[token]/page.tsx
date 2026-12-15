import { redirect } from "next/navigation";
import { createHash } from "node:crypto";
import { createClient } from "@/lib/supabase/server";

export default async function JoinBusiness({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[a-f0-9]{64}$/i.test(token)) redirect("/login?error=invalid_invitation");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/join/${token}`)}`);
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const { error } = await supabase.rpc("accept_business_invitation", { p_token_hash: tokenHash });
  if (error) redirect(`/dashboard?error=${encodeURIComponent(error.message)}`);
  redirect("/dashboard");
}
