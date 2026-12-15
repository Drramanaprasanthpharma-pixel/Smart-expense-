"use client";

import { useState, useTransition } from "react";
import { uploadExpenseEvidence } from "./intake-actions";

export function ExpenseEvidenceUpload({ businessId }: { businessId: string }) {
  const [sourceType, setSourceType] = useState("upi_screenshot");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();

  return (
    <form action={(data) => {
      setMessage("");
      startTransition(async () => {
        try {
          await uploadExpenseEvidence(data);
          setMessage("Uploaded securely. It is now waiting for your review.");
        } catch (error) {
          setMessage(error instanceof Error ? error.message : "Upload failed.");
        }
      });
    }} className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <input type="hidden" name="businessId" value={businessId} />
      <div>
        <h3 className="font-semibold">Add payment proof or bill</h3>
        <p className="mt-1 text-sm text-slate-600">Upload evidence first. Nothing is posted to your accounts until you review and approve it.</p>
      </div>
      <label className="block text-sm font-medium" htmlFor="sourceType">Document type</label>
      <select id="sourceType" name="sourceType" value={sourceType} onChange={(e) => setSourceType(e.target.value)}
        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-ink">
        <option value="upi_screenshot">UPI payment screenshot</option>
        <option value="bank_transfer">Bank transfer screenshot</option>
        <option value="invoice">Bill or invoice</option>
        <option value="cash_receipt">Cash payment receipt</option>
      </select>
      <label className="block text-sm font-medium" htmlFor="evidence">Choose file (JPG, PNG, WEBP or PDF; max 10 MB)</label>
      <input id="evidence" name="evidence" type="file" required accept="image/jpeg,image/png,image/webp,application/pdf"
        className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2" />
      <button disabled={pending} className="w-full rounded-lg bg-ledger px-4 py-3 font-medium text-white disabled:opacity-60">
        {pending ? "Uploading…" : "Upload for review"}
      </button>
      {message && <p role="status" className="text-sm text-slate-700">{message}</p>}
    </form>
  );
}
