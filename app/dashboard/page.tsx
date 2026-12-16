import { createClient } from "@/lib/supabase/server";
import { createBusinessAction } from "./actions";
import FinancialIntake from "@/components/dashboard/FinancialIntake";
import BusinessTeam from "@/components/dashboard/BusinessTeam";
import FinanceActions from "@/components/dashboard/FinanceActions";
import DashboardRealtime from "@/components/dashboard/DashboardRealtime";

type BalanceRow = {
  member_id: string;
  net: number | string;
};
type MemberRow = {
  id: string;
  user_id: string;
  role: string;
  profiles: { full_name: string; email: string } | null;
};
type ExpenseRow = {
  id: string;
  expense_no: number;
  description: string;
  amount: number | string;
  expense_date: string;
  transaction_id: string | null;
  created_at: string;
};
type TransactionRow = {
  id: string;
  amount: number | string;
  source: string;
  occurred_at: string | null;
  status: string;
  reference_id: string | null;
  payer_name: string | null;
  payee_name: string | null;
};
type IntakeRow = {
  id: string;
  storage_path: string;
  original_filename: string;
  document_type: string;
  status: string;
  created_at: string;
  uploaded_by: string;
  extracted_data: Record<string, unknown> | null;
  user_amount: number | null;
  user_notes: string | null;
  user_transaction_date: string | null;
  review_reasons: { code: string; field?: string; detail?: string; confidence?: number; required?: number }[] | null;
};
type SummaryRow = { recorded_expenses: number | string; successful_payments: number | string; outgoing_payments: number | string; pending_reviews: number | string };
type ApprovedIntakeRow = { approved_expense_id: string; resolution: string | null; uploaded_by: string; reviewed_by: string | null };

const inr = (value: number | string) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(Number(value));

const sourceLabels: Record<string, string> = {
  gpay: "Google Pay",
  phonepe: "PhonePe",
  paytm: "Paytm",
  whatsapp: "WhatsApp",
  bank: "Bank transfer",
  cash: "Cash",
  manual: "Manual",
  unknown: "Other",
};

function MetricCard({
  label,
  value,
  detail,
  accent,
}: {
  label: string;
  value: string;
  detail: string;
  accent: "teal" | "blue" | "amber" | "slate";
}) {
  const accents = {
    teal: "bg-teal-50 text-teal-700",
    blue: "bg-blue-50 text-blue-700",
    amber: "bg-amber-50 text-amber-700",
    slate: "bg-slate-100 text-slate-700",
  };
  return (
    <article className="group rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition duration-200 hover:-translate-y-0.5 hover:shadow-md">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-medium text-slate-500">{label}</p>
        <span className={`h-2.5 w-2.5 rounded-full ${accent === "teal" ? "bg-teal-500" : accent === "blue" ? "bg-blue-500" : accent === "amber" ? "bg-amber-500" : "bg-slate-500"}`} />
      </div>
      <p className="mt-3 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">{value}</p>
      <p className={`mt-3 inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ${accents[accent]}`}>{detail}</p>
    </article>
  );
}

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error: onboardingError } = await searchParams;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return (
      <main className="mx-auto max-w-md p-6">
        <h1 className="text-xl font-semibold">Sign in to your business</h1>
        <p className="mt-2 text-sm text-slate-600">Your financial workspace is private and requires an invited team member account.</p>
        <a className="mt-4 inline-block rounded-lg bg-teal-700 px-4 py-2 text-white" href="/login">Continue to sign in</a>
      </main>
    );
  }
  const { data: memberships, error: membershipError } = await supabase
    .from("business_members")
    .select("business_id, role, businesses(name)")
    .eq("user_id", user.id)
    .eq("is_active", true);

  if (membershipError) throw new Error("Could not load your business membership.");
  const active = memberships ?? [];
  if (active.length === 0) {
    return (
      <main className="min-h-screen bg-[radial-gradient(circle_at_top_left,_#ccfbf1,_transparent_42%),_#f8fafc] px-5 py-12">
        <div className="mx-auto max-w-md rounded-3xl border border-slate-200 bg-white p-6 shadow-xl shadow-slate-200/60">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-teal-700">Smart Business Finance</p>
          <h1 className="mt-3 text-3xl font-bold tracking-tight text-slate-950">Create your business</h1>
          <p className="mt-3 text-sm leading-6 text-slate-600">Set up a private workspace. You join as a partner and can invite other partners. Financial records remain protected by authentication and Row Level Security.</p>
          {onboardingError && <p role="alert" className="mt-4 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">{onboardingError}</p>}
          <form action={createBusinessAction} className="mt-6 space-y-4">
            <label htmlFor="businessName" className="block text-sm font-semibold text-slate-800">Business name</label>
            <input id="businessName" name="businessName" required maxLength={100} placeholder="e.g. Ramanaprasanth Pharma" className="w-full rounded-xl border border-slate-300 bg-white px-4 py-3 text-base text-slate-900 outline-none focus:border-teal-600 focus:ring-2 focus:ring-teal-100" />
            <button type="submit" className="w-full rounded-xl bg-teal-700 px-4 py-3 font-semibold text-white transition hover:bg-teal-800">Create business</button>
          </form>
        </div>
      </main>
    );
  }

  const businessId = active[0].business_id;
  const businessName = (active[0].businesses as unknown as { name: string } | null)?.name ?? "Your business";
  const [balancesResult, expensesResult, transactionsResult, intakeResult, membersResult, summaryResult, approvedResult] = await Promise.all([
    supabase.from("partner_balances").select("member_id, net").eq("business_id", businessId),
    supabase.from("expenses").select("id, expense_no, description, amount, expense_date, transaction_id, created_at").eq("business_id", businessId).order("expense_date", { ascending: false }).limit(20),
    supabase.from("transactions").select("id, amount, source, occurred_at, status, reference_id, payer_name, payee_name").eq("business_id", businessId).order("occurred_at", { ascending: false }).limit(20),
    supabase.from("expense_intake").select("id, storage_path, original_filename, document_type, status, created_at, uploaded_by, extracted_data, user_amount, user_notes, user_transaction_date, review_reasons").eq("business_id", businessId).in("status", ["pending_ai_review", "needs_user_review"]).order("created_at", { ascending: false }).limit(10),
    supabase.from("business_members").select("id, user_id, role").eq("business_id", businessId).eq("is_active", true).order("joined_at", { ascending: true }),
    // Totals come from the database over ALL records, never from the few rows shown in the lists below.
    supabase.from("business_financial_summary").select("recorded_expenses, successful_payments, outgoing_payments, pending_reviews").eq("business_id", businessId).maybeSingle(),
    supabase.from("expense_intake").select("approved_expense_id, resolution, uploaded_by, reviewed_by").eq("business_id", businessId).eq("status", "approved").order("reviewed_at", { ascending: false }).limit(60),
  ]);

  const failedQuery = [balancesResult, expensesResult, transactionsResult, intakeResult, membersResult, summaryResult, approvedResult].find(result => result.error);
  if (failedQuery?.error) throw new Error(`Could not load dashboard data: ${failedQuery.error.message}`);

  const balances = (balancesResult.data ?? []) as unknown as BalanceRow[];
  const expenses = (expensesResult.data ?? []) as ExpenseRow[];
  const transactions = (transactionsResult.data ?? []) as TransactionRow[];
  const intake = (intakeResult.data ?? []) as IntakeRow[];
  const rawMembers = membersResult.data ?? [];
  const memberUserIds = [...new Set(rawMembers.map(member => member.user_id))];
  const { data: profiles, error: profilesError } = memberUserIds.length
    ? await supabase.from("profiles").select("id, full_name, email").in("id", memberUserIds)
    : { data: [], error: null };
  if (profilesError) throw new Error(`Could not load team member profiles: ${profilesError.message}`);
  const profilesByUserId = new Map((profiles ?? []).map(profile => [profile.id, profile]));
  const members = rawMembers.map(member => ({
    ...member,
    profiles: profilesByUserId.get(member.user_id) ?? null,
  })) as unknown as MemberRow[];
  const memberNames = Object.fromEntries(members.map(member => [
    member.user_id,
    member.profiles?.full_name || member.profiles?.email || "Team member",
  ]));

  const summary = (summaryResult.data ?? null) as SummaryRow | null;
  const recordedExpenses = Number(summary?.recorded_expenses ?? 0);
  const successfulPayments = Number(summary?.successful_payments ?? 0);
  const outgoingPayments = Number(summary?.outgoing_payments ?? 0);
  const pendingReviews = Number(summary?.pending_reviews ?? 0);
  const approvedByExpense = new Map(((approvedResult.data ?? []) as ApprovedIntakeRow[]).map(row => [row.approved_expense_id, row]));
  const expenseByTransaction = new Map(expenses.filter(expense => expense.transaction_id).map(expense => [expense.transaction_id as string, expense.id]));
  const provenance = (transactionId: string) => {
    const proof = approvedByExpense.get(expenseByTransaction.get(transactionId) ?? "");
    if (!proof) return "";
    const uploader = memberNames[proof.uploaded_by] ?? "Team member";
    return proof.resolution === "auto_recorded"
      ? ` · Auto-recorded from ${uploader}'s upload`
      : ` · Uploaded by ${uploader}, confirmed by ${memberNames[proof.reviewed_by ?? ""] ?? "Team member"}`;
  };

  const transactionRows = transactions.map(transaction => ({
    id: `transaction-${transaction.id}`,
    title: transaction.payee_name || sourceLabels[transaction.source] || "Payment",
    subtitle: `${sourceLabels[transaction.source] || "Other"} · ${transaction.reference_id || "No reference"}${provenance(transaction.id)}`,
    amount: Number(transaction.amount),
    date: transaction.occurred_at || "",
    status: transaction.status,
    kind: "payment",
  }));
  const manualExpenseRows = expenses
    .filter(expense => !expense.transaction_id)
    .map(expense => ({
      id: `expense-${expense.id}`,
      title: expense.description,
      subtitle: `Expense #${expense.expense_no}`,
      amount: Number(expense.amount),
      date: `${expense.expense_date}T00:00:00`,
      status: "recorded",
      kind: "expense",
    }));
  const recentTransactions = [...transactionRows, ...manualExpenseRows]
    .sort((a, b) => new Date(b.date || 0).getTime() - new Date(a.date || 0).getTime())
    .slice(0, 10);

  return (
    <main className="min-h-screen bg-slate-50 text-slate-950">
      <DashboardRealtime businessId={businessId} />
      <header className="sticky top-0 z-20 border-b border-slate-200/80 bg-white/90 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-xl bg-slate-950 text-sm font-bold text-white">SBF</div>
            <div>
              <p className="text-sm font-bold text-slate-950">{businessName}</p>
              <p className="text-xs text-slate-500">Smart Business Finance</p>
            </div>
          </div>
          <div className="hidden items-center gap-2 sm:flex">
            <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">{members.length} active partner{members.length === 1 ? "" : "s"}</span>
            <span className="inline-flex items-center gap-2 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />Live updates</span>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8">
        <section className="relative overflow-hidden rounded-3xl bg-slate-950 px-5 py-7 text-white shadow-xl shadow-slate-300/40 sm:px-8 sm:py-9">
          <div className="absolute -right-24 -top-24 h-64 w-64 rounded-full bg-teal-500/20 blur-3xl" />
          <div className="relative flex flex-wrap items-end justify-between gap-6">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.22em] text-teal-300">Financial overview</p>
              <h1 className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">Good to see you.</h1>
              <p className="mt-2 max-w-xl text-sm leading-6 text-slate-300">Every total is calculated from recorded transactions shared by your active business partners. Uploads that need review are never counted.</p>
            </div>
            <div className="rounded-2xl border border-white/10 bg-white/5 px-4 py-3 backdrop-blur">
              <p className="text-xs text-slate-400">Last refreshed</p>
              <p className="mt-1 text-sm font-semibold">{new Date().toLocaleString("en-IN")}</p>
            </div>
          </div>
        </section>

        <div className="mt-5">
          <BusinessTeam businessId={businessId} />
        </div>

        <section className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <MetricCard label="Recorded expenses" value={inr(recordedExpenses)} detail="All recorded expenses" accent="teal" />
          <MetricCard label="Successful payments" value={inr(successfulPayments)} detail="Recorded successful transactions" accent="blue" />
          <MetricCard label="Pending reviews" value={String(pendingReviews)} detail={pendingReviews ? "Awaiting correction · not counted" : "All caught up"} accent="amber" />
          <MetricCard label="Outgoing payments" value={inr(outgoingPayments)} detail="Successful + pending" accent="slate" />
        </section>

        <section className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(340px,.85fr)]">
          <FinanceActions businessId={businessId} />
          <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-teal-700">Business partners</p>
                <h2 className="mt-1 text-xl font-bold text-slate-950">Shared workspace</h2>
              </div>
              <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">{members.length} members</span>
            </div>
            <div className="mt-4 divide-y divide-slate-100">
              {members.map(member => {
                const balance = balances.find(item => item.member_id === member.id);
                const net = Number(balance?.net ?? 0);
                return (
                  <div key={member.id} className="flex items-center justify-between gap-3 py-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-teal-100 text-sm font-bold text-teal-800">{(member.profiles?.full_name || member.profiles?.email || "P").slice(0, 1).toUpperCase()}</span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-slate-900">{member.profiles?.full_name || "Partner"}</p>
                        <p className="truncate text-xs text-slate-500">{member.role} · {member.profiles?.email || "No email"}</p>
                      </div>
                    </div>
                    <span className={`shrink-0 text-xs font-semibold ${net > 0 ? "text-teal-700" : net < 0 ? "text-red-600" : "text-slate-500"}`}>{net === 0 ? "Settled" : net > 0 ? `+${inr(net)}` : `-${inr(Math.abs(net))}`}</span>
                  </div>
                );
              })}
            </div>
          </section>
        </section>

        <section className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(340px,.85fr)]">
          <FinancialIntake businessId={businessId} initialItems={intake} memberNames={memberNames} />
          <section className="h-fit rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-teal-700">Activity</p>
                <h2 className="mt-1 text-xl font-bold text-slate-950">Recent transactions</h2>
              </div>
              <span className="text-xs font-semibold text-slate-500">Latest 10</span>
            </div>
            <div className="mt-4 divide-y divide-slate-100">
              {recentTransactions.map(transaction => (
                <article key={transaction.id} className="flex items-center justify-between gap-3 py-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl ${transaction.kind === "payment" ? "bg-blue-50 text-blue-700" : "bg-teal-50 text-teal-700"}`}>
                      <span className="text-sm font-bold">{transaction.kind === "payment" ? "↑" : "−"}</span>
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-900">{transaction.title}</p>
                      <p className="truncate text-xs text-slate-500">{transaction.subtitle}</p>
                      <p className="mt-1 text-[11px] text-slate-400">{transaction.date ? new Date(transaction.date).toLocaleString("en-IN") : "Date unavailable"}</p>
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="text-sm font-bold text-slate-950">−{inr(transaction.amount)}</p>
                    <p className={`mt-1 text-[11px] font-semibold ${transaction.status === "success" || transaction.status === "recorded" ? "text-emerald-700" : transaction.status === "pending" ? "text-amber-700" : "text-red-700"}`}>{transaction.status === "recorded" ? "Recorded" : transaction.status}</p>
                  </div>
                </article>
              ))}
              {!recentTransactions.length && <p className="py-8 text-center text-sm text-slate-500">No financial transactions yet.</p>}
            </div>
          </section>
        </section>
      </div>
    </main>
  );
}
