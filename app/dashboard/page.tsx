import { createClient } from "@/lib/supabase/server";
import { createBusinessAction } from "./actions";

interface BalanceRow {
  member_id: string;
  net: number | string;
  business_members: { profiles: { full_name: string } | null } | null;
}

const inr = (n: number | string) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(Number(n));

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error: onboardingError } = await searchParams;
  const supabase = await createClient();
  const { data: memberships } = await supabase.from("business_members").select("business_id, businesses(name)").limit(1);
  const m = memberships?.[0];
  if (!m) {
    return (
      <main className="mx-auto max-w-md space-y-5 p-6">
        <div>
          <p className="text-sm font-medium uppercase tracking-wide text-ledger">Welcome to Smart Business Finance</p>
          <h1 className="mt-2 text-2xl font-semibold">Create your business</h1>
          <p className="mt-2 text-slate-600">Set up your business workspace to start tracking expenses, partner contributions and balances. You will be its owner.</p>
        </div>
        {onboardingError && <p role="alert" className="rounded-lg bg-amber-100 p-3 text-sm text-amber-900">{onboardingError}</p>}
        <form action={createBusinessAction} className="space-y-3">
          <label htmlFor="businessName" className="block text-sm font-medium">Business name</label>
          <input id="businessName" name="businessName" type="text" required maxLength={100} placeholder="e.g. Ramanaprasanth Pharma" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-3 text-base text-ink" />
          <button type="submit" className="w-full rounded-lg bg-ledger px-4 py-3 font-medium text-white">Create business</button>
        </form>
        <p className="text-xs text-slate-500">Your business workspace is private to its members. You can invite partners after setup.</p>
      </main>
    );
  }
  const [{ data: balances }, { data: expenses }] = await Promise.all([
    supabase.from("partner_balances").select("member_id, net, business_members(profiles(full_name))").eq("business_id", m.business_id),
    supabase.from("expenses").select("expense_no, description, amount, expense_date").eq("business_id", m.business_id).order("created_at", { ascending: false }).limit(10),
  ]);
  const total = (expenses ?? []).reduce((a, e) => a + Number(e.amount), 0);
  // @ts-expect-error nested relation typing
  const name = m.businesses?.name as string;
  return (
    <main className="mx-auto max-w-3xl space-y-8 p-6">
      <h1 className="text-2xl font-semibold">{name}</h1>
      <section>
        <h2 className="mb-2 text-lg font-medium">Partner balances</h2>
        <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200">
          {((balances ?? []) as unknown as BalanceRow[]).map((b) => (
            <li key={b.member_id} className="flex justify-between p-3">
              <span>{b.business_members?.profiles?.full_name || "Partner"}</span>
              <span className={Number(b.net) < 0 ? "text-red-600" : "text-ledger"}>
                {Number(b.net) === 0 ? "Settled" : Number(b.net) > 0 ? `Is owed ${inr(b.net)}` : `Owes ${inr(-Number(b.net))}`}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2 className="mb-2 text-lg font-medium">Recent expenses · {inr(total)}</h2>
        {(expenses ?? []).length === 0 ? <p className="text-slate-600">No expenses recorded yet.</p> : (
          <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200">
            {expenses!.map((e) => (
              <li key={e.expense_no} className="flex justify-between p-3"><span>#{e.expense_no} {e.description}</span><span>{inr(e.amount)}</span></li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
