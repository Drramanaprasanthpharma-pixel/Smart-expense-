import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import ReviewForm from "@/components/dashboard/ReviewForm";
import { StatusPill } from "@/components/dashboard/ui";
import { defaultSplit, normalizeExtracted, type Member } from "@/lib/review";

export default async function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/dashboard");

  // Row Level Security returns nothing unless the caller belongs to this upload's business.
  const { data: intake } = await supabase.from("expense_intake")
    .select("id, business_id, uploaded_by, reviewed_by, status, storage_path, original_filename, mime_type, extracted_data, created_at, reviewed_at, rejection_reason, approved_expense_id")
    .eq("id", id).maybeSingle();
  if (!intake) notFound();

  const today = new Date().toISOString().slice(0, 10);
  const [{ data: dir }, { data: own }, { data: signed }, { data: audit }] = await Promise.all([
    supabase.from("member_directory").select("member_id, user_id, display_name, role, is_active").eq("business_id", intake.business_id),
    supabase.from("ownership_periods").select("member_id, percent, effective_from, effective_to").eq("business_id", intake.business_id).lte("effective_from", today),
    supabase.storage.from("screenshots").createSignedUrl(intake.storage_path, 3600),
    supabase.from("audit_logs").select("action, actor, at, new_data").eq("table_name", "expense_intake").eq("row_id", id).order("at", { ascending: true }),
  ]);
  const members = (dir ?? []).filter(m => m.is_active).map(m => ({ member_id: m.member_id, user_id: m.user_id, display_name: m.display_name, role: m.role })) as Member[];
  const nameOf = (uid?: string | null) => (dir ?? []).find(m => m.user_id === uid)?.display_name ?? "Team member";
  const currentOwn = (own ?? []).filter(o => !o.effective_to || o.effective_to > today);
  const split = defaultSplit(members.map(m => m.member_id), currentOwn);
  const extracted = normalizeExtracted(intake.extracted_data);
  const uploaderMember = members.find(m => m.user_id === intake.uploaded_by)?.member_id ?? members.find(m => m.user_id === user.id)?.member_id ?? "";

  // Warn if the transaction reference detected here is already recorded.
  let duplicateNote: string | null = null;
  const ref = extracted?.transaction_id?.value;
  if (ref && intake.status !== "approved") {
    const { data: dup } = await supabase.from("transactions").select("id").eq("business_id", intake.business_id).eq("reference_id", ref).limit(1);
    if (dup?.length) duplicateNote = `A payment with transaction ID ${ref} is already recorded. Approving this would create a duplicate, so it will be blocked.`;
  }

  // Activity timeline built from the immutable audit log.
  let prevStatus = "";
  const activity = (audit ?? []).map(a => {
    const d = (a.new_data ?? {}) as { status?: string; extracted_data?: { schema?: number; error?: string }; rejection_reason?: string };
    let text = "Updated";
    if (a.action === "INSERT") text = "Uploaded the screenshot";
    else if (d.status === "approved" && prevStatus !== "approved") text = "Approved and recorded the expense";
    else if (d.status === "rejected" && prevStatus !== "rejected") text = d.rejection_reason ? `Rejected: ${d.rejection_reason}` : "Rejected the upload";
    else if (d.status === "needs_user_review" && prevStatus === "pending_ai_review") text = d.extracted_data?.error ? "Automatic reading failed" : "Payment details read automatically";
    prevStatus = d.status ?? prevStatus;
    return { who: nameOf(a.actor), at: a.at as string, text };
  });

  const open = intake.status === "needs_user_review" || intake.status === "pending_ai_review";
  return (
    <main className="mx-auto max-w-5xl space-y-5 p-4 sm:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link href="/dashboard" className="text-sm font-medium text-ledger">← Back to dashboard</Link>
        <StatusPill status={intake.status} />
      </div>
      <header>
        <h1 className="text-2xl font-bold">Review payment</h1>
        <p className="mt-1 text-sm text-slate-600">Uploaded by {nameOf(intake.uploaded_by)} on {new Date(intake.created_at).toLocaleString("en-IN")}. Compare each detail with the screenshot, correct anything that is wrong, then confirm.</p>
      </header>
      {intake.status === "approved" && <p className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">Approved by {nameOf(intake.reviewed_by)}{intake.reviewed_at ? ` on ${new Date(intake.reviewed_at).toLocaleString("en-IN")}` : ""}. This payment is recorded on the dashboard.</p>}
      {intake.status === "rejected" && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">Rejected by {nameOf(intake.reviewed_by)}{intake.rejection_reason ? `: ${intake.rejection_reason}` : "."}</p>}
      <ReviewForm
        intakeId={intake.id} businessId={intake.business_id} open={open} canSaveReading={intake.uploaded_by === user.id}
        fileUrl={signed?.signedUrl ?? null} mimeType={intake.mime_type} fileName={intake.original_filename}
        extracted={extracted} members={members} defaultPayer={uploaderMember} defaultSplit={split} duplicateNote={duplicateNote}
      />
      <section className="rounded-xl border border-slate-200 bg-white p-4">
        <h2 className="text-sm font-semibold">Activity</h2>
        <ul className="mt-2 space-y-1 text-sm text-slate-600">
          {activity.map((a, i) => <li key={i}><span className="font-medium text-ink">{a.who}</span> · {a.text} <span className="text-xs text-slate-400">({new Date(a.at).toLocaleString("en-IN")})</span></li>)}
          {!activity.length && <li>No activity recorded yet.</li>}
        </ul>
      </section>
    </main>
  );
}
