import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createBusinessAction } from "./actions";
import UploadProof from "@/components/dashboard/UploadProof";
import LiveRefresh from "@/components/dashboard/LiveRefresh";
import { StatusPill, inr } from "@/components/dashboard/ui";
import { normalizeExtracted } from "@/lib/review";

interface BalanceRow { member_id: string; net: number | string }
const fmt = (d: string) => new Date(d).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ error?: string; recorded?: string; rejected?: string }> }) {
  const sp = await searchParams;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const { data: memberships } = await supabase.from("business_members").select("business_id, role, businesses(name)").eq("user_id", user?.id ?? "").eq("is_active", true);
  const active = memberships ?? [];

  if (active.length === 0) return (
    <main className="mx-auto max-w-md space-y-6 p-6">
      <div><p className="text-sm font-medium uppercase tracking-wide text-ledger">Smart Business Finance</p><h1 className="mt-2 text-2xl font-semibold">Get started</h1><p className="mt-2 text-slate-600">Your records stay private to your business team. Start a new business, or join one with an invitation code from its owner.</p></div>
      {sp.error && <p role="alert" className="rounded-lg bg-amber-100 p-3 text-sm text-amber-900">{sp.error}</p>}
      <form action={createBusinessAction} className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="font-semibold">I own the business</h2>
        <label htmlFor="yourName" className="block text-sm font-medium">Your name</label>
        <input id="yourName" name="yourName" required maxLength={80} placeholder="e.g. Ramanaprasanth" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-3 text-base text-ink" />
        <label htmlFor="businessName" className="block text-sm font-medium">Business name</label>
        <input id="businessName" name="businessName" required maxLength={100} placeholder="e.g. Ramanaprasanth Pharma" className="w-full rounded-lg border border-slate-300 bg-white px-3 py-3 text-base text-ink" />
        <button type="submit" className="w-full rounded-lg bg-ledger px-4 py-3 font-medium text-white">Create business</button>
      </form>
      <div className="rounded-2xl border border-slate-200 bg-white p-4"><h2 className="font-semibold">I was invited</h2><p className="mt-1 text-sm text-slate-600">Enter the code the owner sent you.</p><Link href="/join" className="mt-3 block rounded-lg border border-ledger px-4 py-3 text-center font-medium text-ledger">Join with a code</Link></div>
    </main>
  );

  const businessId = active[0].business_id;
  const isOwner = active[0].role === "owner";
  const businessName = (active[0].businesses as unknown as { name: string } | null)?.name ?? "Your business";

  const [{ data: summary }, { data: dir }, { data: balances }, { data: expenses }, { data: pending }, { data: recentProofs }] = await Promise.all([
    supabase.from("business_summary").select("total_expenses, total_successful_payments, pending_reviews, proof_uploads, active_members").eq("business_id", businessId).maybeSingle(),
    supabase.from("member_directory").select("member_id, user_id, display_name, role, is_active").eq("business_id", businessId),
    supabase.from("partner_balances").select("member_id, net").eq("business_id", businessId),
    supabase.from("expenses").select("id, expense_no, description, amount, expense_date, recorded_by, transaction_id").eq("business_id", businessId).order("created_at", { ascending: false }).limit(10),
    supabase.from("expense_intake").select("id, original_filename, status, created_at, uploaded_by, extracted_data, storage_path, mime_type").eq("business_id", businessId).in("status", ["pending_ai_review", "needs_user_review"]).order("created_at", { ascending: false }).limit(10),
    supabase.from("expense_intake").select("id, status, created_at, uploaded_by, reviewed_by, reviewed_at, extracted_data, storage_path, mime_type, approved_expense_id").eq("business_id", businessId).in("status", ["approved", "rejected", "failed"]).order("created_at", { ascending: false }).limit(10),
  ]);
  const members = dir ?? [];
  const nameOf = (uid?: string | null) => members.find(m => m.user_id === uid)?.display_name ?? "Team member";
  const nameOfMember = (mid: string) => members.find(m => m.member_id === mid)?.display_name ?? "Partner";

  const expenseIds = (expenses ?? []).map(e => e.id);
  const txIds = (expenses ?? []).map(e => e.transaction_id).filter(Boolean) as string[];
  const [{ data: txs }, { data: proofs }] = await Promise.all([
    txIds.length ? supabase.from("transactions").select("id, payee_name, upi_id, reference_id, status, source, payment_app").in("id", txIds) : Promise.resolve({ data: [] as never[] }),
    expenseIds.length ? supabase.from("expense_intake").select("id, approved_expense_id, uploaded_by, reviewed_by").in("approved_expense_id", expenseIds) : Promise.resolve({ data: [] as never[] }),
  ]);

  const thumbPaths = [...(pending ?? []), ...(recentProofs ?? [])].filter(i => i.mime_type !== "application/pdf").map(i => i.storage_path);
  const { data: signed } = thumbPaths.length ? await supabase.storage.from("screenshots").createSignedUrls(thumbPaths, 3600) : { data: [] };
  const thumb = (path: string) => signed?.find(s => s.path === path)?.signedUrl ?? null;
  const amountOf = (data: unknown) => normalizeExtracted(data)?.amount?.value;
  const payeeOf = (data: unknown) => normalizeExtracted(data)?.payee_name?.value;

  const pendingCount = Number(summary?.pending_reviews ?? 0);
  const Thumb = ({ path, mime }: { path: string; mime: string }) => {
    const url = mime === "application/pdf" ? null : thumb(path);
    // eslint-disable-next-line @next/next/no-img-element
    return url ? <img src={url} alt="Payment proof preview" className="h-16 w-12 shrink-0 rounded-md border border-slate-200 object-cover object-top" /> : <span className="flex h-16 w-12 shrink-0 items-center justify-center rounded-md border border-slate-200 bg-slate-50 text-[10px] text-slate-500">{mime === "application/pdf" ? "PDF" : "…"}</span>;
  };

  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4 sm:p-8">
      <LiveRefresh />
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-widest text-ledger">Smart Business Finance</p>
          <h1 className="mt-1 text-2xl font-bold">{businessName}</h1>
          <p className="mt-1 text-sm text-slate-500">Shared with {members.filter(m => m.is_active).map(m => m.display_name).join(", ")}</p>
        </div>
        <Link href="/dashboard/team" className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium">{isOwner ? "Team & invites" : "Team"}</Link>
      </header>

      {sp.recorded && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">Expense recorded. Your whole team can see it now.</p>}
      {sp.rejected && <p role="status" className="rounded-lg border border-slate-200 bg-white p-3 text-sm text-slate-700">Upload rejected. Nothing was recorded.</p>}
      {user?.is_anonymous && <p className="rounded-lg border border-slate-200 bg-white p-3 text-xs text-slate-600">You are using a temporary guest session on this device. Clearing browser data signs you out of this business. <Link href="/dashboard/team" className="font-medium text-ledger">Keep access by linking an email</Link>.</p>}
      {pendingCount > 0 && <Link href={`/dashboard/review/${pending?.[0]?.id ?? ""}`} className="block rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm font-medium text-amber-900">{pendingCount} payment{pendingCount === 1 ? "" : "s"} waiting for review →</Link>}

      <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <article className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs text-slate-500 sm:text-sm">Total business expenses</p><p className="mt-2 text-xl font-semibold sm:text-2xl">{inr(summary?.total_expenses ?? 0)}</p></article>
        <article className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs text-slate-500 sm:text-sm">Successful payments</p><p className="mt-2 text-xl font-semibold sm:text-2xl">{inr(summary?.total_successful_payments ?? 0)}</p></article>
        <article className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs text-slate-500 sm:text-sm">Pending reviews</p><p className="mt-2 text-xl font-semibold sm:text-2xl">{pendingCount}</p></article>
        <article className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-xs text-slate-500 sm:text-sm">Proof uploads</p><p className="mt-2 text-xl font-semibold sm:text-2xl">{Number(summary?.proof_uploads ?? 0)}</p></article>
      </section>

      <UploadProof businessId={businessId} />

      <section>
        <h2 className="mb-3 text-lg font-semibold">Pending review</h2>
        <div className="space-y-3">
          {(pending ?? []).map(i => (
            <Link key={i.id} href={`/dashboard/review/${i.id}`} className="flex gap-3 rounded-xl border border-amber-200 bg-white p-3">
              <Thumb path={i.storage_path} mime={i.mime_type} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">{amountOf(i.extracted_data) ? inr(amountOf(i.extracted_data)!) : "Amount not detected"}</p><StatusPill status={i.status} /></div>
                <p className="truncate text-sm text-slate-700">{payeeOf(i.extracted_data) ?? "Receiver not detected"}</p>
                <p className="text-xs text-slate-500">Uploaded by {nameOf(i.uploaded_by)} · {fmt(i.created_at)}</p>
              </div>
            </Link>
          ))}
          {!pending?.length && <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">Nothing waiting for review.</p>}
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold">Recent transactions</h2>
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white"><ul className="divide-y divide-slate-200">
          {(expenses ?? []).map(e => {
            const tx = (txs ?? []).find((t: { id: string }) => t.id === e.transaction_id) as { payee_name?: string; upi_id?: string; reference_id?: string; payment_app?: string } | undefined;
            const pr = (proofs ?? []).find((p: { approved_expense_id: string }) => p.approved_expense_id === e.id) as { uploaded_by: string; reviewed_by: string } | undefined;
            return (
              <li key={e.id} className="space-y-1 p-4">
                <div className="flex items-start justify-between gap-3"><div className="min-w-0"><p className="font-medium">{e.description}</p><p className="text-xs text-slate-500">{e.expense_date} · #{e.expense_no}{tx?.payee_name ? ` · Paid to ${tx.payee_name}` : ""}</p></div><span className="shrink-0 font-semibold">{inr(e.amount)}</span></div>
                {(tx?.upi_id || tx?.reference_id) && <p className="break-all text-xs text-slate-500">{tx?.upi_id}{tx?.upi_id && tx?.reference_id ? " · " : ""}{tx?.reference_id ? `Ref ${tx.reference_id}` : ""}</p>}
                <p className="text-xs text-slate-500">{pr ? `Uploaded by ${nameOf(pr.uploaded_by)} · Approved by ${nameOf(pr.reviewed_by)}` : `Recorded by ${nameOf(e.recorded_by)}`}</p>
              </li>
            );
          })}
          {!expenses?.length && <li className="p-4 text-sm text-slate-500">No expenses recorded yet. Upload your first payment proof above.</li>}
        </ul></div>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold">Payment proofs</h2>
        <div className="space-y-3">
          {(recentProofs ?? []).map(i => (
            <Link key={i.id} href={`/dashboard/review/${i.id}`} className="flex gap-3 rounded-xl border border-slate-200 bg-white p-3">
              <Thumb path={i.storage_path} mime={i.mime_type} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-semibold">{amountOf(i.extracted_data) ? inr(amountOf(i.extracted_data)!) : "Amount not detected"}</p><StatusPill status={i.status} /></div>
                <p className="truncate text-sm text-slate-700">{payeeOf(i.extracted_data) ?? "Receiver not detected"}</p>
                <p className="text-xs text-slate-500">Uploaded by {nameOf(i.uploaded_by)}{i.reviewed_by ? ` · ${i.status === "rejected" ? "Rejected" : "Approved"} by ${nameOf(i.reviewed_by)}` : ""}</p>
              </div>
            </Link>
          ))}
          {!recentProofs?.length && <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">Approved and rejected uploads will appear here.</p>}
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold">Partner balances</h2>
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white"><ul className="divide-y divide-slate-200">
          {((balances ?? []) as BalanceRow[]).map(b => <li key={b.member_id} className="flex justify-between gap-3 p-4"><span>{nameOfMember(b.member_id)}</span><span className={Number(b.net) < 0 ? "font-medium text-red-600" : "font-medium text-ledger"}>{Number(b.net) === 0 ? "Settled" : Number(b.net) > 0 ? `Is owed ${inr(b.net)}` : `Owes ${inr(-Number(b.net))}`}</span></li>)}
          {!balances?.length && <li className="p-4 text-sm text-slate-500">No partner balances yet.</li>}
        </ul></div>
      </section>
    </main>
  );
}
