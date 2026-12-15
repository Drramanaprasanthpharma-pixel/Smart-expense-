import { createClient } from "@/lib/supabase/server";
import { createBusinessAction } from "./actions";
import FinancialIntake from "@/components/dashboard/FinancialIntake";

interface BalanceRow { member_id: string; net: number | string; business_members: { profiles: { full_name: string } | null } | null; }
const inr = (n: number | string) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(Number(n));

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error: onboardingError } = await searchParams;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { data: memberships } = await supabase.from("business_members").select("business_id, businesses(name)").eq("user_id", user?.id ?? "").eq("is_active", true);
  const active = memberships ?? [];
  if (active.length === 0) return (
    <main className="mx-auto max-w-md space-y-5 p-6">
      <div><p className="text-sm font-medium uppercase tracking-wide text-ledger">Welcome to Smart Business Finance</p><h1 className="mt-2 text-2xl font-semibold">Create your business</h1><p className="mt-2 text-slate-600">Set up your workspace. Your account becomes its owner, and your financial records stay private to its members.</p></div>
      {onboardingError && <p role="alert" className="rounded-lg bg-amber-100 p-3 text-sm text-amber-900">{onboardingError}</p>}
      <form action={createBusinessAction} className="space-y-3"><label htmlFor="businessName" className="block text-sm font-medium">Business name</label><input id="businessName" name="businessName" required maxLength={100} placeholder="e.g. Ramanaprasanth Pharma" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-3 text-base text-ink" /><button type="submit" className="w-full rounded-lg bg-ledger px-4 py-3 font-medium text-white">Create business</button></form>
      <p className="text-xs text-slate-500">You can invite partners after setup.</p>
    </main>
  );
  const businessId = active[0].business_id;
  const businessName = (active[0].businesses as unknown as { name: string } | null)?.name ?? "Your business";
  const [{ data: balances }, { data: expenses }, { data: transactions }, { data: intake }] = await Promise.all([
    supabase.from("partner_balances").select("member_id, net, business_members(profiles(full_name))").eq("business_id", businessId),
    supabase.from("expenses").select("expense_no, description, amount, expense_date").eq("business_id", businessId).order("expense_date", { ascending: false }).limit(10),
    supabase.from("transactions").select("id, amount, source, occurred_at, status").eq("business_id", businessId),
    supabase.from("expense_intake").select("id, status").eq("business_id", businessId).in("status", ["pending_ai_review", "needs_user_review"]),
  ]);
  const totalExpenses = (expenses ?? []).reduce((sum, e) => sum + Number(e.amount), 0);
  const totalPayments = (transactions ?? []).filter(t => t.status === "success").reduce((sum, t) => sum + Number(t.amount), 0);
  return (
    <main className="mx-auto max-w-5xl space-y-7 p-5 sm:p-8">
      <header className="flex flex-wrap items-start justify-between gap-3"><div><p className="text-xs font-semibold uppercase tracking-widest text-ledger">Smart Business Finance</p><h1 className="mt-1 text-2xl font-bold">{businessName}</h1><p className="mt-1 text-sm text-slate-500">Your financial overview</p></div><span className="rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800">AI approval: review required</span></header>
      <section className="grid gap-3 sm:grid-cols-3">
        <article className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-sm text-slate-500">Recorded expenses</p><p className="mt-2 text-2xl font-semibold">{inr(totalExpenses)}</p></article>
        <article className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-sm text-slate-500">Successful payments</p><p className="mt-2 text-2xl font-semibold">{inr(totalPayments)}</p></article>
        <article className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-sm text-slate-500">Items awaiting review</p><p className="mt-2 text-2xl font-semibold">{intake?.length ?? 0}</p></article>
      </section>
      <FinancialIntake businessId={businessId} />
      <section><h2 className="mb-3 text-lg font-semibold">Partner balances</h2><div className="overflow-hidden rounded-xl border border-slate-200 bg-white"><ul className="divide-y divide-slate-200">{((balances ?? []) as unknown as BalanceRow[]).map(b => <li key={b.member_id} className="flex justify-between gap-3 p-4"><span>{b.business_members?.profiles?.full_name || "Partner"}</span><span className={Number(b.net) < 0 ? "font-medium text-red-600" : "font-medium text-ledger"}>{Number(b.net) === 0 ? "Settled" : Number(b.net) > 0 ? `Is owed ${inr(b.net)}` : `Owes ${inr(-Number(b.net))}`}</span></li>)}{!balances?.length && <li className="p-4 text-sm text-slate-500">No partner balances yet.</li>}</ul></div></section>
      <section><div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-semibold">Recent expenses</h2><span className="text-sm text-slate-500">Latest 10</span></div><div className="overflow-hidden rounded-xl border border-slate-200 bg-white"><ul className="divide-y divide-slate-200">{(expenses ?? []).map(e => <li key={e.expense_no} className="flex items-center justify-between gap-3 p-4"><div><p className="font-medium">{e.description}</p><p className="text-xs text-slate-500">{e.expense_date} · #{e.expense_no}</p></div><span className="font-semibold">{inr(e.amount)}</span></li>)}{!expenses?.length && <li className="p-4 text-sm text-slate-500">No expenses recorded yet. Upload your first payment proof above.</li>}</ul></div></section>
    </main>
  );
}
