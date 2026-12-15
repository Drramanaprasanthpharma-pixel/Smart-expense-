"use client";

import { useState, useTransition } from "react";
import { recordExpenseAction, sendPaymentAction } from "@/app/dashboard/finance-actions";

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Could not save this transaction.";
}

export default function FinanceActions({ businessId }: { businessId: string }) {
  const [active, setActive] = useState<"expense" | "payment">("expense");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();

  function submit(action: (formData: FormData) => Promise<{ message: string }>) {
    return (formData: FormData) => {
      setMessage("");
      startTransition(async () => {
        try {
          setMessage((await action(formData)).message);
        } catch (error) {
          setMessage(errorMessage(error));
        }
      });
    };
  }

  const fieldClass = "mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-100";

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-teal-700">Quick actions</p>
          <h2 className="mt-1 text-xl font-bold text-slate-950">Record money movement</h2>
        </div>
        <span className="rounded-full bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-800">Shared with partners</span>
      </div>
      <div className="mt-4 grid grid-cols-2 rounded-xl bg-slate-100 p-1">
        <button type="button" onClick={() => setActive("expense")} className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${active === "expense" ? "bg-white text-slate-950 shadow-sm" : "text-slate-500"}`}>Record expense</button>
        <button type="button" onClick={() => setActive("payment")} className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${active === "payment" ? "bg-white text-slate-950 shadow-sm" : "text-slate-500"}`}>Send payment</button>
      </div>

      {active === "expense" ? (
        <form action={submit(recordExpenseAction)} className="mt-4 grid gap-3 sm:grid-cols-2">
          <input type="hidden" name="businessId" value={businessId} />
          <label className="text-xs font-semibold text-slate-700">Amount (₹)<input name="amount" required min="0.01" step="0.01" type="number" inputMode="decimal" placeholder="0.00" className={fieldClass} /></label>
          <label className="text-xs font-semibold text-slate-700">Expense date<input name="expenseDate" required type="date" defaultValue={new Date().toISOString().slice(0, 10)} className={fieldClass} /></label>
          <label className="text-xs font-semibold text-slate-700 sm:col-span-2">Description<input name="description" required maxLength={240} placeholder="e.g. Office supplies" className={fieldClass} /></label>
          <label className="text-xs font-semibold text-slate-700 sm:col-span-2">Notes<textarea name="notes" rows={2} maxLength={500} placeholder="Optional context" className={fieldClass} /></label>
          <button disabled={pending} className="sm:col-span-2 rounded-lg bg-teal-700 px-4 py-3 text-sm font-semibold text-white transition hover:bg-teal-800 disabled:opacity-50">{pending ? "Saving…" : "Record expense"}</button>
        </form>
      ) : (
        <form action={submit(sendPaymentAction)} className="mt-4 grid gap-3 sm:grid-cols-2">
          <input type="hidden" name="businessId" value={businessId} />
          <label className="text-xs font-semibold text-slate-700">Amount (₹)<input name="amount" required min="0.01" step="0.01" type="number" inputMode="decimal" placeholder="0.00" className={fieldClass} /></label>
          <label className="text-xs font-semibold text-slate-700">Payment date & time<input name="occurredAt" required type="datetime-local" defaultValue={new Date().toISOString().slice(0, 16)} className={fieldClass} /></label>
          <label className="text-xs font-semibold text-slate-700">Recipient<input name="payeeName" required maxLength={120} placeholder="Business or person" className={fieldClass} /></label>
          <label className="text-xs font-semibold text-slate-700">Payment source<select name="source" defaultValue="gpay" className={fieldClass}><option value="gpay">Google Pay</option><option value="phonepe">PhonePe</option><option value="paytm">Paytm</option><option value="bank">Bank</option><option value="whatsapp">WhatsApp</option><option value="unknown">Other</option></select></label>
          <label className="text-xs font-semibold text-slate-700">Transaction ID / UTR<input name="referenceId" required maxLength={80} placeholder="Unique reference" className={fieldClass} /></label>
          <label className="text-xs font-semibold text-slate-700">UPI ID (optional)<input name="upiId" maxLength={120} placeholder="name@bank" className={fieldClass} /></label>
          <label className="text-xs font-semibold text-slate-700 sm:col-span-2">Description<input name="description" required maxLength={240} placeholder="What is this payment for?" className={fieldClass} /></label>
          <p className="sm:col-span-2 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-900">Only record a payment after its success is verified. Pending or failed payments are not counted as successful.</p>
          <button disabled={pending} className="sm:col-span-2 rounded-lg bg-slate-950 px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-50">{pending ? "Saving…" : "Confirm & send payment"}</button>
        </form>
      )}
      {message && <p role="status" className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-sm font-medium text-slate-700">{message}</p>}
    </section>
  );
}
