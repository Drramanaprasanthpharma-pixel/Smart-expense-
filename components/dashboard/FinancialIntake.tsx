"use client";

import { useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";

const TYPES = [
  { value: "upi", label: "UPI payment screenshot" },
  { value: "bank_transfer", label: "Bank transfer screenshot" },
  { value: "invoice", label: "Bill or invoice" },
  { value: "cash_receipt", label: "Cash payment receipt" },
] as const;

export default function FinancialIntake({ businessId }: { businessId: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<(typeof TYPES)[number]["value"]>("upi");
  const [purpose, setPurpose] = useState("");
  const [amount, setAmount] = useState("");
  const [occurredOn, setOccurredOn] = useState(new Date().toISOString().slice(0, 10));
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) { setMessage("Choose a screenshot, bill, invoice or receipt first."); return; }
    if (file.size > 10 * 1024 * 1024) { setMessage("File must be 10 MB or smaller."); return; }
    const allowed = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
    if (!allowed.includes(file.type)) { setMessage("Upload a JPG, PNG, WEBP or PDF file."); return; }
    setBusy(true); setMessage("");
    try {
      const supabase = createClient();
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) throw new Error("Your session expired. Sign in again.");
      const id = crypto.randomUUID();
      const extension = file.name.split(".").pop()?.toLowerCase() || "bin";
      const path = `${businessId}/intake/${id}.${extension}`;
      const { error: uploadError } = await supabase.storage.from("screenshots").upload(path, file, { contentType: file.type, upsert: false });
      if (uploadError) throw uploadError;
      const { error: rowError } = await supabase.from("expense_intake").insert({
        id, business_id: businessId, uploaded_by: user.id, document_type: kind,
        storage_path: path, original_filename: file.name, mime_type: file.type,
        file_size: file.size, status: "pending_ai_review",
        user_notes: purpose.trim() || null, user_amount: amount ? Number(amount) : null,
        user_transaction_date: occurredOn || null,
      });
      if (rowError) {
        await supabase.storage.from("screenshots").remove([path]);
        throw rowError;
      }
      setMessage("Upload received. It is saved privately and waiting for AI extraction and your approval.");
      setFile(null); setPurpose(""); setAmount("");
      if (inputRef.current) inputRef.current.value = "";
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Upload failed. Please try again.");
    } finally { setBusy(false); }
  }

  return <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
    <div className="mb-4"><p className="text-xs font-semibold uppercase tracking-widest text-ledger">AI expense capture</p><h2 className="mt-1 text-xl font-semibold">Upload payment proof</h2><p className="mt-1 text-sm text-slate-600">Add a screenshot or receipt. The record stays pending until its details and partner split are reviewed and approved.</p></div>
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium">Document type<select value={kind} onChange={e => setKind(e.target.value as typeof kind)} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-3">{TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>
        <label className="text-sm font-medium">Payment / bill date<input type="date" value={occurredOn} onChange={e => setOccurredOn(e.target.value)} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-3" /></label>
      </div>
      <label className="block text-sm font-medium">Upload file<input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={e => setFile(e.target.files?.[0] ?? null)} required className="mt-1 block w-full rounded-lg border border-dashed border-slate-300 p-3 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-teal-50 file:px-3 file:py-2 file:font-medium file:text-teal-800" /><span className="mt-1 block text-xs font-normal text-slate-500">JPG, PNG, WEBP or PDF · maximum 10 MB</span></label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-medium">Amount (optional)<input inputMode="decimal" type="number" min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} placeholder="AI / reviewer can verify" className="mt-1 block w-full rounded-lg border border-slate-300 p-3" /></label>
        <label className="text-sm font-medium">What was this for? (optional)<input value={purpose} onChange={e => setPurpose(e.target.value)} maxLength={240} placeholder="e.g. Medicine stock purchase" className="mt-1 block w-full rounded-lg border border-slate-300 p-3" /></label>
      </div>
      <div className="flex flex-wrap items-center gap-3"><button disabled={busy || !file} className="rounded-lg bg-ledger px-5 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Uploading…" : "Upload for review"}</button>{file && <span className="text-xs text-slate-500">{file.name}</span>}</div>
      {message && <p role="status" className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700">{message}</p>}
    </form>
    <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">AI approval rule: review required · Partner allocation rule: custom. No upload is automatically posted as an expense.</p>
  </section>;
}
