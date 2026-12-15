import { createClient } from "@/lib/supabase/server";
import { createBusinessAction } from "./actions";
import FinancialIntake from "@/components/dashboard/FinancialIntake";
import BusinessTeam from "@/components/dashboard/BusinessTeam";

interface BalanceRow { member_id: string; net: number | string; business_members: { profiles: { full_name: string } | null } | null; }
interface IntakeRow {
  id: string; original_filename: string; document_type: string; status: string; created_at: string;
  extracted_data: { amount_candidates?: string[]; date_candidates?: string[]; reference_candidates?: string[]; upi_ids?: string[]; notes?: string[]; field_confidence?: Record<string,number>; receiver_name?: string | null; receiver_upi_id?: string | null; payment_app?: string } | null;
  user_amount: number | null; user_notes: string | null; user_transaction_date: string | null; uploaded_by: string;
}
const inr = (n: number | string) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(Number(n));
const documentLabel: Record<string, string> = { upi: "UPI payment", bank_transfer: "Bank transfer", invoice: "Bill / invoice", cash_receipt: "Cash receipt" };

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error: onboardingError } = await searchParams;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return <main className="mx-auto max-w-md p-6"><h1 className="text-xl font-semibold">Sign in to your business</h1><p className="mt-2 text-sm text-slate-600">Your financial workspace is private and requires an invited team member account.</p><a className="mt-4 inline-block rounded-lg bg-ledger px-4 py-2 text-white" href="/login">Continue to sign in</a></main>;
  const { data: memberships } = await supabase.from("business_members").select("business_id, role, businesses(name)").eq("user_id", user.id).eq("is_active", true);
  const active = memberships ?? [];
  if (active.length === 0) return (
    <main className="mx-auto max-w-md space-y-5 p-6">
      <div><p className="text-sm font-medium uppercase tracking-wide text-ledger">Welcome to Smart Business Finance</p><h1 className="mt-2 text-2xl font-semibold">Create your business</h1><p className="mt-2 text-slate-600">Set up a private workspace. You become its owner and can invite up to two partners. Existing member access remains protected by Supabase authentication and Row Level Security.</p></div>
      {onboardingError && <p role="alert" className="rounded-lg bg-amber-100 p-3 text-sm text-amber-900">{onboardingError}</p>}
      <form action={createBusinessAction} className="space-y-3"><label htmlFor="businessName" className="block text-sm font-medium">Business name</label><input id="businessName" name="businessName" required maxLength={100} placeholder="e.g. Ramanaprasanth Pharma" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-3 text-base text-ink" /><button type="submit" className="w-full rounded-lg bg-ledger px-4 py-3 font-medium text-white">Create business</button></form>
      <p className="text-xs text-slate-500">Have an invitation link? Open it after signing in to join a team.</p>
    </main>
  );
  const businessId = active[0].business_id;
  const businessName = (active[0].businesses as unknown as { name: string } | null)?.name ?? "Your business";
  const [{ data: balances }, { data: expenses }, { data: transactions }, { data: intake }, { data: members }] = await Promise.all([
    supabase.from("partner_balances").select("member_id, net, business_members(profiles(full_name))").eq("business_id", businessId),
    supabase.from("expenses").select("expense_no, description, amount, expense_date").eq("business_id", businessId).order("expense_date", { ascending: false }).limit(10),
    supabase.from("transactions").select("id, amount, source, occurred_at, status").eq("business_id", businessId).order("occurred_at", { ascending: false }).limit(10),
    supabase.from("expense_intake").select("id, original_filename, document_type, status, created_at, extracted_data, user_amount, user_notes, user_transaction_date, uploaded_by").eq("business_id", businessId).in("status", ["pending_ai_review", "needs_user_review"]).order("created_at", { ascending: false }).limit(10),
    supabase.from("business_members").select("id, user_id, role, profiles(full_name,email)").eq("business_id", businessId).eq("is_active", true),
  ]);
  const totalExpenses = (expenses ?? []).reduce((sum, e) => sum + Number(e.amount), 0);
  const totalPayments = (transactions ?? []).filter(t => t.status === "success").reduce((sum, t) => sum + Number(t.amount), 0);
  const reviewItems = (intake ?? []) as IntakeRow[];
  const memberProfiles = (members ?? []) as unknown as { id:string; user_id:string; role:string; profiles:{full_name:string;email:string}|null }[];
  const memberNames = new Map(memberProfiles.map(m => [m.user_id, m.profiles?.full_name || m.profiles?.email || "Team member"]));
  return (
    <main className="mx-auto max-w-5xl space-y-7 p-5 sm:p-8">
      <header className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-widest text-ledger">Smart Business Finance</p><h1 className="mt-1 text-2xl font-bold">{businessName}</h1><p className="mt-1 text-sm text-slate-500">Shared financial overview · {memberProfiles.length} active member{memberProfiles.length===1?"":"s"}</p></div><span className="rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800">Approval required</span></header>
      <BusinessTeam businessId={businessId} isOwner={active[0].role === "owner"} />
      <section className="grid gap-3 sm:grid-cols-3">
        <article className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-sm text-slate-500">Recorded expenses</p><p className="mt-2 text-2xl font-semibold">{inr(totalExpenses)}</p></article>
        <article className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-sm text-slate-500">Successful payments</p><p className="mt-2 text-2xl font-semibold">{inr(totalPayments)}</p></article>
        <article className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-sm text-slate-500">Pending reviews</p><p className="mt-2 text-2xl font-semibold">{reviewItems.length}</p></article>
      </section>
      <FinancialIntake businessId={businessId} />
      <section><div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">Payment proof review queue</h2><span className="text-xs text-slate-500">Latest 10</span></div><div className="space-y-3">{reviewItems.map(item => { const extracted = item.extracted_data ?? {}; return <article key={item.id} className="rounded-xl border border-slate-200 bg-white p-4"><div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-semibold">{documentLabel[item.document_type] ?? item.document_type}</p><p className="break-all text-xs text-slate-500">{item.original_filename}</p><p className="text-xs text-slate-500">Uploaded by {memberNames.get(item.uploaded_by) ?? "Team member"}</p></div><span className="rounded-full bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-800">Needs review</span></div><div className="mt-3 grid gap-2 text-sm sm:grid-cols-2"><p><span className="text-slate-500">Amount:</span> {item.user_amount ? inr(item.user_amount) : extracted.amount_candidates?.length ? extracted.amount_candidates.map(v=>inr(v)).join(" · ") : "Not detected"}</p><p><span className="text-slate-500">Transaction date:</span> {item.user_transaction_date ?? extracted.date_candidates?.join(" · ") ?? "Not detected"}</p><p><span className="text-slate-500">Receiver:</span> {extracted.receiver_name || "Not detected"}</p><p><span className="text-slate-500">UPI IDs:</span> {extracted.upi_ids?.join(" · ") || "Not detected"}</p><p><span className="text-slate-500">Payment app:</span> {extracted.payment_app || "Not detected"}</p><p className="sm:col-span-2"><span className="text-slate-500">Reference candidates:</span> {extracted.reference_candidates?.join(" · ") || "Not detected"}</p></div>{extracted.notes?.length ? <ul className="mt-2 list-disc pl-5 text-xs text-amber-800">{extracted.notes.map(note => <li key={note}>{note}</li>)}</ul> : null}<p className="mt-3 text-xs text-slate-400">Uploaded {new Date(item.created_at).toLocaleString("en-IN")}. OCR suggestions are unverified.</p></article>; })}{!reviewItems.length && <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">No documents awaiting review.</p>}</div></section>
      <section><h2 className="mb-3 text-lg font-semibold">Partner balances</h2><div className="overflow-hidden rounded-xl border border-slate-200 bg-white"><ul className="divide-y divide-slate-200">{((balances ?? []) as unknown as BalanceRow[]).map(b => <li key={b.member_id} className="flex justify-between gap-3 p-4"><span>{b.business_members?.profiles?.full_name || "Partner"}</span><span className={Number(b.net) < 0 ? "font-medium text-red-600" : "font-medium text-ledger"}>{Number(b.net) === 0 ? "Settled" : Number(b.net) > 0 ? `Is owed ${inr(b.net)}` : `Owes ${inr(-Number(b.net))}`}</span></li>)}{!balances?.length && <li className="p-4 text-sm text-slate-500">No partner balances yet.</li>}</ul></div></section>
      <section><div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">Recent expenses</h2><span className="text-sm text-slate-500">Latest 10</span></div><div className="overflow-hidden rounded-xl border border-slate-200 bg-white"><ul className="divide-y divide-slate-200">{(expenses ?? []).map(e => <li key={e.expense_no} className="flex items-center justify-between gap-3 p-4"><div><p className="font-medium">{e.description}</p><p className="text-xs text-slate-500">{e.expense_date} · #{e.expense_no}</p></div><span className="font-semibold">{inr(e.amount)}</span></li>)}{!expenses?.length && <li className="p-4 text-sm text-slate-500">No expenses recorded yet. Upload your first payment proof above.</li>}</ul></div></section>
      <section><h2 className="mb-3 text-lg font-semibold">Team members</h2><ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">{memberProfiles.map(m=><li key={m.id} className="flex justify-between gap-3 p-3 text-sm"><span>{m.profiles?.full_name || m.profiles?.email || "Member"}</span><span className="text-slate-500">{m.role}</span></li>)}</ul></section>
    </main>
  );
}
