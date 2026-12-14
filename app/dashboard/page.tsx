import { createClient } from "@/lib/supabase/server";

interface BalanceRow {
  member_id: string;
  net: number | string;
  business_members: { profiles: { full_name: string } | null } | null;
}

const inr = (n: number | string) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(Number(n));

export default async function Dashboard() {
  const supabase = await createClient();
  const { data: memberships } = await supabase.from("business_members").select("business_id, businesses(name)").limit(1);
  const m = memberships?.[0];
  if (!m) {
    return (
      <main className="mx-auto max-w-md p-6">
        <h1 className="text-2xl font-semibold">No business yet</h1>
        <p className="mt-2 text-slate-600">Ask a partner to add you, or create your business from the Supabase SQL editor with <code>{"select create_business('Your name');"}</code> until the onboarding screen ships.</p>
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
