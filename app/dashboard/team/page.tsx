import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import TeamPanel from "@/components/dashboard/TeamPanel";

export default async function TeamPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { data: ms } = await supabase.from("business_members").select("business_id, role").eq("user_id", user?.id ?? "").eq("is_active", true);
  const m = ms?.[0];
  if (!m) return <main className="p-6"><Link href="/dashboard" className="text-ledger">← Back</Link><p className="mt-4">You are not part of a business yet.</p></main>;

  const [{ data: dir }, { data: invites }, { data: me }] = await Promise.all([
    supabase.from("member_directory").select("member_id, display_name, role, is_active, joined_at").eq("business_id", m.business_id).order("joined_at"),
    // Owners only (enforced by Row Level Security). Explicit columns: the code hash is never readable.
    supabase.from("business_invites").select("id, max_uses, use_count, expires_at, revoked_at, created_at").eq("business_id", m.business_id).order("created_at", { ascending: false }).limit(10),
    supabase.from("profiles").select("full_name").eq("id", user?.id ?? "").maybeSingle(),
  ]);
  const active = (dir ?? []).filter(x => x.is_active);
  return (
    <main className="mx-auto max-w-xl space-y-5 p-4 sm:p-8">
      <Link href="/dashboard" className="text-sm font-medium text-ledger">← Back to dashboard</Link>
      <h1 className="text-2xl font-bold">Team</h1>
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="font-semibold">Members ({active.length})</h2>
        <ul className="mt-2 divide-y divide-slate-100">{active.map(x => <li key={x.member_id} className="flex justify-between py-2 text-sm"><span>{x.display_name}</span><span className="text-slate-500">{x.role === "owner" ? "Owner" : "Partner"}</span></li>)}</ul>
        <p className="mt-2 text-xs text-slate-500">Everyone here sees the same business dashboard and approved records.</p>
      </section>
      <TeamPanel businessId={m.business_id} isOwner={m.role === "owner"} isGuest={Boolean(user?.is_anonymous)} myName={me?.full_name ?? ""} invites={invites ?? []} teamFull={active.length >= 4} />
    </main>
  );
}
