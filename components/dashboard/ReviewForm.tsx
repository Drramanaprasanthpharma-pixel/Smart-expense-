"use client";

import { useMemo, useState, useTransition } from "react";
import { createClient } from "@/lib/supabase/client";
import { getExtractionProvider } from "@/lib/ocr";
import type { ExtractedPayment, ReviewFieldKey } from "@/lib/ocr/types";
import { equalSplit, type Member, type SplitRow } from "@/lib/review";
import { approveIntakeAction, rejectIntakeAction } from "@/app/dashboard/review/actions";
import { ConfidenceBadge } from "./ui";

interface Props {
  intakeId: string; businessId: string; open: boolean; canSaveReading: boolean;
  fileUrl: string | null; mimeType: string; fileName: string;
  extracted: ExtractedPayment | null; members: Member[]; defaultPayer: string; defaultSplit: SplitRow[]; duplicateNote: string | null;
}

const fieldCls = "mt-1 block w-full rounded-lg border border-slate-300 bg-white p-3 text-base text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-100 disabled:bg-slate-50";
const labelCls = "block text-sm font-semibold text-slate-800";

type Vals = Record<ReviewFieldKey, string> & { date: string; time: string };

function initial(x: ExtractedPayment | null): Vals {
  const at = x?.paid_at?.value ?? "";
  return {
    amount: x?.amount?.value ?? "", payee_name: x?.payee_name?.value ?? "", payee_upi_id: x?.payee_upi_id?.value ?? "", payer_upi_id: x?.payer_upi_id?.value ?? "",
    transaction_id: x?.transaction_id?.value ?? "", paid_at: at, status: x?.status?.value ?? "", payment_app: x?.payment_app?.value ?? "",
    date: at.slice(0, 10), time: at.includes("T") ? at.slice(11, 16) : "",
  };
}

export default function ReviewForm(p: Props) {
  const [x, setX] = useState<ExtractedPayment | null>(p.extracted);
  const [orig, setOrig] = useState<Vals>(() => initial(p.extracted));
  const [v, setV] = useState<Vals>(() => initial(p.extracted));
  const [description, setDescription] = useState(() => (p.extracted?.payee_name?.value ? `Payment to ${p.extracted.payee_name.value}` : ""));
  const [notes, setNotes] = useState("");
  const [payer, setPayer] = useState(p.defaultPayer);
  const [split, setSplit] = useState<SplitRow[]>(p.defaultSplit);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, startTransition] = useTransition();
  const [reading, setReading] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");

  const total = Math.round(split.reduce((s, r) => s + (Number.isFinite(r.percent) ? r.percent : 0), 0) * 100) / 100;
  const edited = (k: keyof Vals) => v[k] !== orig[k];
  const conf = (k: ReviewFieldKey) => (x?.[k] as { confidence?: "high" | "medium" | "low" } | undefined)?.confidence;
  const alts = (k: ReviewFieldKey) => ((x?.[k] as { alternatives?: string[] } | undefined)?.alternatives ?? []);
  const set = (k: keyof Vals, val: string) => setV(s => ({ ...s, [k]: val }));
  const needsReading = !x || !x.readable || !!x.error;
  const disabled = !p.open || busy;

  const preset = useMemo(() => p.members.map(m => m.member_id), [p.members]);

  async function readAgain() {
    if (!p.fileUrl) return;
    setReading(true); setError(""); setInfo("Reading…");
    try {
      const blob = await (await fetch(p.fileUrl)).blob();
      const provider = await getExtractionProvider();
      const res = await provider.extract(blob, { mimeType: p.mimeType, onProgress: setInfo });
      setX(res); const n = initial(res); setOrig(n); setV(n);
      if (res.payee_name?.value) setDescription(d => d || `Payment to ${res.payee_name!.value}`);
      if (p.canSaveReading) await createClient().from("expense_intake").update({ extracted_data: res, document_type: res.document_type, ocr_engine: res.engine, status: "needs_user_review" }).eq("id", p.intakeId);
      setInfo(res.error ? "" : "Finished reading. Please check the details below.");
      if (res.error) setError(res.error);
    } catch { setInfo(""); setError("Could not read the file again. Enter the details from the screenshot."); }
    finally { setReading(false); }
  }

  function approve() {
    setError("");
    startTransition(async () => {
      const r = await approveIntakeAction(p.intakeId, {
        amount: v.amount, payeeName: v.payee_name, payeeUpi: v.payee_upi_id, payerUpi: v.payer_upi_id, transactionId: v.transaction_id,
        date: v.date, time: v.time, status: v.status, paymentApp: v.payment_app, description, notes, payerMemberId: payer, split, source: x?.source ?? "unknown",
      });
      if (r && !r.ok) setError(r.error);
    });
  }
  function reject() {
    startTransition(async () => { const r = await rejectIntakeAction(p.intakeId, reason); if (r && !r.ok) setError(r.error); });
  }

  const field = (k: ReviewFieldKey, label: string, children: React.ReactNode) => (
    <div key={k}>
      <div className="flex flex-wrap items-center justify-between gap-2"><span className={labelCls}>{label}</span><ConfidenceBadge confidence={conf(k)} edited={edited(k === "paid_at" ? "date" : k)} /></div>
      {children}
      {!v[k === "paid_at" ? "date" : k] && !edited(k === "paid_at" ? "date" : k) && <p className="mt-1 text-xs text-slate-500">Not detected. Enter it from the screenshot if it is visible.</p>}
      {alts(k).length > 0 && <p className="mt-1 text-xs text-slate-500">Also seen: {alts(k).map(a => <button type="button" key={a} disabled={disabled} onClick={() => k === "paid_at" ? (set("date", a.slice(0, 10)), set("time", a.includes("T") ? a.slice(11, 16) : "")) : set(k, a)} className="mr-1 rounded border border-slate-300 bg-white px-1.5 py-0.5 text-slate-700">{a}</button>)}</p>}
    </div>
  );

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <section className="rounded-xl border border-slate-200 bg-white p-3 lg:sticky lg:top-4 lg:self-start">
        <h2 className="mb-2 text-sm font-semibold">Original screenshot</h2>
        {p.fileUrl ? (p.mimeType === "application/pdf"
          ? <iframe src={p.fileUrl} title="Uploaded PDF" className="h-[70vh] w-full rounded-lg border border-slate-200" />
          // eslint-disable-next-line @next/next/no-img-element
          : <a href={p.fileUrl} target="_blank" rel="noreferrer"><img src={p.fileUrl} alt={`Uploaded proof ${p.fileName}`} className="max-h-[75vh] w-full rounded-lg border border-slate-200 object-contain" /></a>)
          : <p className="rounded-lg bg-slate-50 p-4 text-sm text-slate-600">The preview could not be loaded. Reload the page.</p>}
        <p className="mt-2 break-all text-xs text-slate-500">{p.fileName} · tap the image to open it full size</p>
      </section>

      <div className="space-y-5">
        {needsReading && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <p className="font-semibold">{x?.error ? "Automatic reading did not finish" : "Nothing could be read automatically"}</p>
            <p className="mt-1">{x?.error ?? x?.notes?.[0] ?? "Enter the details from the screenshot."}</p>
            {p.open && p.fileUrl && <button type="button" onClick={readAgain} disabled={reading} className="mt-3 rounded-lg border border-amber-400 bg-white px-4 py-2 font-medium disabled:opacity-60">{reading ? "Reading…" : "Try reading again"}</button>}
          </div>
        )}
        {x && !needsReading && x.notes.length > 0 && (
          <ul className="list-disc space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-4 pl-8 text-sm text-amber-900">{x.notes.map(n => <li key={n}>{n}</li>)}</ul>
        )}
        {p.duplicateNote && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{p.duplicateNote}</p>}

        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="text-lg font-semibold">Payment details</h2>
          {field("amount", "Amount paid (₹)", <><input inputMode="decimal" value={v.amount} disabled={disabled} onChange={e => set("amount", e.target.value)} placeholder="Not detected" className={fieldCls} /></>)}
          {field("payee_name", "Paid to", <><input value={v.payee_name} disabled={disabled} onChange={e => set("payee_name", e.target.value)} placeholder="Not detected" className={fieldCls} /></>)}
          {field("payee_upi_id", "Receiver UPI ID", <><input value={v.payee_upi_id} disabled={disabled} autoCapitalize="none" onChange={e => set("payee_upi_id", e.target.value)} placeholder="Not detected" className={fieldCls} /></>)}
          {field("payer_upi_id", "Payer UPI ID (if shown)", <><input value={v.payer_upi_id} disabled={disabled} autoCapitalize="none" onChange={e => set("payer_upi_id", e.target.value)} placeholder="Not detected" className={fieldCls} /></>)}
          {field("transaction_id", "Transaction ID / UTR", <><input value={v.transaction_id} disabled={disabled} onChange={e => set("transaction_id", e.target.value)} placeholder="Not detected" className={fieldCls} /></>)}
          {field("paid_at", "Payment date and time", <>
            <div className="grid grid-cols-2 gap-3"><input type="date" value={v.date} disabled={disabled} onChange={e => set("date", e.target.value)} className={fieldCls} /><input type="time" value={v.time} disabled={disabled} onChange={e => set("time", e.target.value)} className={fieldCls} /></div>
          </>)}
          {field("status", "Payment status", <>
            <select value={v.status} disabled={disabled} onChange={e => set("status", e.target.value)} className={fieldCls}>
              <option value="">Not detected</option><option value="success">Successful</option><option value="pending">Pending</option><option value="failed">Failed</option>
            </select>
          </>)}
          {field("payment_app", "Payment app / bank", <><input value={v.payment_app} disabled={disabled} onChange={e => set("payment_app", e.target.value)} placeholder="Not detected" className={fieldCls} /></>)}
        </section>

        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
          <h2 className="text-lg font-semibold">Record as business expense</h2>
          <label className={labelCls}>What was this payment for?<input value={description} disabled={disabled} maxLength={200} onChange={e => setDescription(e.target.value)} placeholder="e.g. Medicine stock purchase" className={fieldCls} /></label>
          <label className={labelCls}>Paid by (partner)
            <select value={payer} disabled={disabled} onChange={e => setPayer(e.target.value)} className={fieldCls}>{p.members.map(m => <option key={m.member_id} value={m.member_id}>{m.display_name}</option>)}</select>
          </label>
          <div>
            <div className="flex items-center justify-between"><span className={labelCls}>Who bears the cost (%)</span><button type="button" disabled={disabled} onClick={() => setSplit(equalSplit(preset))} className="text-xs font-medium text-ledger">Split equally</button></div>
            <div className="mt-2 space-y-2">{split.map((r, i) => (
              <div key={r.member_id} className="flex items-center gap-3"><span className="min-w-0 flex-1 truncate text-sm">{p.members.find(m => m.member_id === r.member_id)?.display_name}</span>
                <input inputMode="decimal" value={Number.isNaN(r.percent) ? "" : String(r.percent)} disabled={disabled} onChange={e => setSplit(s => s.map((q, j) => j === i ? { ...q, percent: e.target.value === "" ? NaN : Number(e.target.value) } : q))} className="w-24 rounded-lg border border-slate-300 bg-white p-2 text-right text-base text-slate-900" aria-label="Percent" /><span className="text-sm text-slate-500">%</span></div>
            ))}</div>
            <p className={`mt-2 text-sm ${total === 100 ? "text-emerald-700" : "text-red-700"}`}>Total {total}% {total === 100 ? "✓" : "· must be exactly 100%"}</p>
          </div>
          <label className={labelCls}>Notes (optional)<textarea value={notes} disabled={disabled} maxLength={500} rows={2} onChange={e => setNotes(e.target.value)} className={fieldCls} /></label>
        </section>

        {info && <p role="status" className="rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900">{info}</p>}
        {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        {p.open ? (
          <div className="space-y-3">
            {v.status !== "success" && <p className="text-sm text-amber-800">Only a successful payment can be recorded. Set Status to Successful once you have checked the screenshot.</p>}
            <button type="button" onClick={approve} disabled={busy || reading || v.status !== "success"} className="w-full rounded-xl bg-ledger px-5 py-4 text-base font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Saving…" : "Confirm and record expense"}</button>
            {!rejecting ? <button type="button" onClick={() => setRejecting(true)} disabled={busy} className="w-full rounded-xl border border-slate-300 bg-white px-5 py-3 font-medium text-slate-700">Reject this upload</button> : (
              <div className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
                <label className={labelCls}>Reason (optional)<input value={reason} maxLength={300} onChange={e => setReason(e.target.value)} className={fieldCls} placeholder="e.g. Duplicate, wrong business" /></label>
                <div className="flex gap-2"><button type="button" onClick={reject} disabled={busy} className="flex-1 rounded-lg bg-red-600 px-4 py-3 font-medium text-white disabled:opacity-60">Reject</button><button type="button" onClick={() => setRejecting(false)} className="flex-1 rounded-lg border border-slate-300 bg-white px-4 py-3">Cancel</button></div>
              </div>)}
            <p className="text-xs text-slate-500">Screenshots are supporting evidence, not proof the money moved. Please check the details against your bank or UPI app. This will be recorded under your name as the reviewer.</p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
