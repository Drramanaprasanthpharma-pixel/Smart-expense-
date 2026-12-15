"use client";

import { useRef, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { buildFinancialOcrResult } from "@/lib/financial-ocr";

const TYPES = [
  { value: "upi", label: "UPI payment screenshot" },
  { value: "bank_transfer", label: "Bank transfer screenshot" },
  { value: "invoice", label: "Bill or invoice" },
  { value: "cash_receipt", label: "Cash payment receipt" },
] as const;

type TesseractWorker = { recognize: (image: HTMLCanvasElement | File) => Promise<{ data: { text: string } }>; terminate: () => Promise<void> };
type TesseractApi = { createWorker: (lang: string, oem: number, options: Record<string, unknown>) => Promise<TesseractWorker> };
type PdfDocument = { numPages: number; getPage: (n: number) => Promise<{ getViewport: (opts: { scale: number }) => { width: number; height: number }; render: (opts: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number } }) => { promise: Promise<void> } }> };
type PdfApi = { getDocument: (opts: { data: ArrayBuffer }) => { promise: Promise<PdfDocument> }; GlobalWorkerOptions: { workerSrc: string } };
declare global { interface Window { Tesseract?: TesseractApi; pdfjsLib?: PdfApi } }

type Extracted = ReturnType<typeof buildFinancialOcrResult>;
function errorMessage(error: unknown) {
  if (error && typeof error === "object" && "message" in error) return String(error.message);
  return error instanceof Error ? error.message : "Unexpected error. Please try again.";
}
function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[data-sbf-src="${src}"]`);
    if (existing?.dataset.loaded === "true") { resolve(); return; }
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("Could not load the free OCR library.")), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = src; script.async = true; script.dataset.sbfSrc = src;
    script.onload = () => { script.dataset.loaded = "true"; resolve(); };
    script.onerror = () => { script.remove(); reject(new Error("Could not load the free OCR library. Check your internet connection and retry.")); };
    document.head.appendChild(script);
  });
}
async function readDocumentWithOcr(file: File, onProgress: (message: string) => void) {
  await loadScript("https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js");
  if (!window.Tesseract) throw new Error("The OCR engine did not initialize.");
  let worker: TesseractWorker | null = null;
  try {
    worker = await window.Tesseract.createWorker("eng", 1, {
      workerPath: "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js",
      corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1",
      langPath: "https://tessdata.projectnaptha.com/4.0.0",
      logger: (event: { status?: string; progress?: number }) => {
        if (event.status === "recognizing text" && typeof event.progress === "number") onProgress(`Reading document… ${Math.round(event.progress * 100)}%`);
      },
    });
    if (file.type === "application/pdf") {
      onProgress("Opening PDF…");
      await loadScript("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js");
      if (!window.pdfjsLib) throw new Error("PDF reader did not initialize.");
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
      const pdf = await window.pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
      const chunks: string[] = [];
      const pageLimit = Math.min(pdf.numPages, 3);
      for (let pageNo = 1; pageNo <= pageLimit; pageNo++) {
        onProgress(`Reading PDF page ${pageNo} of ${pageLimit}…`);
        const page = await pdf.getPage(pageNo);
        const viewport = page.getViewport({ scale: 1.6 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Could not prepare PDF page for reading.");
        await page.render({ canvasContext: context, viewport }).promise;
        const result = await worker.recognize(canvas);
        chunks.push(result.data.text); canvas.width = 0; canvas.height = 0;
      }
      if (pdf.numPages > pageLimit) chunks.push(`[Only the first ${pageLimit} pages were scanned. Review remaining pages manually.]`);
      return chunks.join("\n\n");
    }
    onProgress("Reading screenshot…");
    return (await worker.recognize(file)).data.text;
  } finally { if (worker) await worker.terminate(); }
}
function candidateValue(values: string[]) { return values.length === 1 ? values[0] : ""; }
function formatDateCandidate(value: string) {
  const dmy = value.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2,"0")}-${dmy[1].padStart(2,"0")}`;
  const iso = value.match(/^\d{4}-\d{2}-\d{2}$/);
  if (iso) return value;
  const named = value.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?[,]?\s+(\d{4})$/);
  if (named) {
    const months = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
    const month = months.indexOf(named[2].slice(0,3).toLowerCase());
    if (month >= 0) return `${named[3]}-${String(month+1).padStart(2,"0")}-${named[1].padStart(2,"0")}`;
  }
  return "";
}

export default function FinancialIntake({ businessId }: { businessId: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<(typeof TYPES)[number]["value"]>("upi");
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState<"success" | "error">("success");
  const [intakeId, setIntakeId] = useState<string | null>(null);
  const [storagePath, setStoragePath] = useState<string | null>(null);
  const [extracted, setExtracted] = useState<Extracted | null>(null);
  const [amount, setAmount] = useState("");
  const [receiver, setReceiver] = useState("");
  const [receiverUpi, setReceiverUpi] = useState("");
  const [payerUpi, setPayerUpi] = useState("");
  const [reference, setReference] = useState("");
  const [occurredOn, setOccurredOn] = useState("");
  const [status, setStatus] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const supabase = createClient();

  async function selectFile(next: File | null) {
    setFile(next); setExtracted(null); setIntakeId(null); setStoragePath(null);
    setMessage(""); setMessageType("success");
    setPreviewUrl(current => { if (current) URL.revokeObjectURL(current); return next && next.type.startsWith("image/") ? URL.createObjectURL(next) : ""; });
    if (!next) return;
    if (next.size > 10 * 1024 * 1024) { setMessageType("error"); setMessage("File must be 10 MB or smaller."); return; }
    if (!["image/jpeg","image/png","image/webp","application/pdf"].includes(next.type)) { setMessageType("error"); setMessage("Upload a JPG, PNG, WEBP or PDF file."); return; }
    await uploadAndScan(next);
  }

  async function uploadAndScan(next: File) {
    setBusy(true); setMessage("Uploading securely…");
    let uploadedPath: string | null = null;
    const id = crypto.randomUUID();
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) throw new Error("Your session expired. Sign in again.");
      const { error: readinessError } = await supabase.from("expense_intake").select("id").limit(1);
      if (readinessError) {
        if (readinessError.code === "42P01" || readinessError.message.includes("expense_intake")) throw new Error("Upload setup is not finished yet. Apply migration 0004_expense_intake.sql first.");
        throw new Error(`Could not verify upload setup: ${readinessError.message}`);
      }
      const path = `${businessId}/intake/${id}.${next.name.split(".").pop()?.toLowerCase() || "bin"}`;
      const { error: uploadError } = await supabase.storage.from("screenshots").upload(path, next, { contentType: next.type, upsert: false });
      if (uploadError) throw new Error(`File upload failed: ${uploadError.message}`);
      uploadedPath = path;
      const { error: rowError } = await supabase.from("expense_intake").insert({
        id, business_id: businessId, uploaded_by: user.id, document_type: kind, storage_path: path,
        original_filename: next.name, mime_type: next.type, file_size: next.size, status: "pending_ai_review",
      });
      if (rowError) throw new Error(`File uploaded, but the review record could not be saved: ${rowError.message}`);
      uploadedPath = null; setIntakeId(id); setStoragePath(path);
      await supabase.from("expense_intake_audit").insert({
        intake_id: id, business_id: businessId, actor: user.id, action: "uploaded",
        payload: { filename: next.name, mime_type: next.type, size: next.size, document_type: kind },
      });
      setMessage("Upload complete. Reading the document on this device…");
      const rawText = await readDocumentWithOcr(next, setMessage);
      const result = buildFinancialOcrResult(rawText);
      const { error: updateError } = await supabase.from("expense_intake").update({
        extracted_data: result, status: "needs_user_review",
      }).eq("id", id).eq("business_id", businessId);
      if (updateError) throw new Error(`OCR finished but results could not be saved: ${updateError.message}`);
      await supabase.from("expense_intake_audit").insert({
        intake_id: id, business_id: businessId, actor: user.id, action: "ocr_saved",
        payload: { engine: result.engine, fields_detected: Object.keys(result.field_confidence), notes: result.notes },
      });
      setExtracted(result);
      setAmount(candidateValue(result.amount_candidates));
      setReceiver(result.receiver_name ?? "");
      setReceiverUpi(result.receiver_upi_id ?? "");
      setPayerUpi(result.payer_upi_id ?? "");
      setReference(candidateValue(result.reference_candidates));
      setOccurredOn(result.date_candidates.length === 1 ? formatDateCandidate(result.date_candidates[0]) : "");
      setStatus(result.transaction_status ?? "");
      setMessage(result.text.trim() ? "Reading complete. Verify every suggested field before submitting for approval." : "No readable text found. Enter the fields manually; nothing has been recorded as an expense.");
    } catch (error) {
      if (uploadedPath) await supabase.storage.from("screenshots").remove([uploadedPath]);
      if (intakeId !== id) {
        setMessageType("error"); setMessage(errorMessage(error));
      } else {
        setExtracted({ ...buildFinancialOcrResult(""), notes: [errorMessage(error), "OCR was unavailable. Enter the details manually."] });
        setMessageType("error"); setMessage(`Your file is safely uploaded, but OCR did not complete: ${errorMessage(error)}`);
      }
    } finally { setBusy(false); }
  }

  async function saveReview() {
    if (!intakeId) return;
    setReviewBusy(true); setMessage("");
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) throw new Error("Your session expired. Sign in again.");
      const reviewed = {
        amount: amount.trim() ? Number(amount) : null, receiver_name: receiver.trim() || null,
        receiver_upi_id: receiverUpi.trim() || null, payer_upi_id: payerUpi.trim() || null,
        transaction_reference: reference.trim() || null, transaction_date: occurredOn || null,
        payment_status: status || null, reviewed_by: user.id, reviewed_at: new Date().toISOString(),
      };
      if (reviewed.amount !== null && (!Number.isFinite(reviewed.amount) || reviewed.amount <= 0)) throw new Error("Enter a valid positive amount.");
      const { error } = await supabase.from("expense_intake").update({
        reviewed_data: reviewed, user_amount: reviewed.amount, user_transaction_date: reviewed.transaction_date,
        status: "needs_user_review",
      }).eq("id", intakeId).eq("business_id", businessId);
      if (error) throw new Error(`Could not save your review: ${error.message}`);
      const { error: auditError } = await supabase.from("expense_intake_audit").insert({
        intake_id: intakeId, business_id: businessId, actor: user.id, action: "review_saved",
        payload: reviewed,
      });
      if (auditError) throw new Error(`Review was saved but its audit event could not be recorded: ${auditError.message}`);
      setMessage("Your corrections are saved. A business owner can approve this item before it becomes a financial record.");
      setMessageType("success");
    } catch (error) { setMessageType("error"); setMessage(errorMessage(error)); }
    finally { setReviewBusy(false); }
  }

  async function getScreenshotUrl() {
    if (!storagePath) return "";
    const { data, error } = await supabase.storage.from("screenshots").createSignedUrl(storagePath, 300);
    if (error) throw error;
    return data.signedUrl;
  }

  const fieldClass = "mt-1 block w-full rounded-lg border border-slate-300 bg-white p-3 text-base text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-100";
  const labelClass = "block text-sm font-semibold text-slate-800";
  const confidence = (field: string) => extracted?.field_confidence[field] ? `${Math.round(extracted.field_confidence[field] * 100)}% confidence · OCR suggestion` : "Not detected";
  return <section className="rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-sm">
    <div className="mb-4"><p className="text-xs font-semibold uppercase tracking-widest text-ledger">Free on-device OCR</p><h2 className="mt-1 text-xl font-semibold text-slate-900">Upload payment proof</h2><p className="mt-1 text-sm text-slate-600">Selecting a screenshot starts private upload and automatic reading immediately. Every field remains editable and every payment requires human approval.</p></div>
    <div className="space-y-4">
      <label className={labelClass}>Document type<select value={kind} onChange={e => setKind(e.target.value as typeof kind)} disabled={busy || !!intakeId} className={fieldClass}>{TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>
      <label className={labelClass}>Choose screenshot / receipt<input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" disabled={busy} onChange={e => { const picked = e.target.files?.[0] ?? null; void selectFile(picked); }} className="mt-1 block w-full rounded-lg border border-dashed border-slate-300 bg-white p-3 text-sm font-normal text-slate-800 file:mr-3 file:rounded-md file:border-0 file:bg-teal-50 file:px-3 file:py-2 file:font-semibold file:text-teal-800" /><span className="mt-1 block text-xs font-normal text-slate-500">JPG, PNG, WEBP or PDF · maximum 10 MB. PDF scanning reads up to the first 3 pages.</span></label>
      {file && <p className="break-all text-xs text-slate-500">{file.name}</p>}
      {busy && <p role="status" aria-live="polite" className="rounded-lg bg-sky-50 p-3 text-sm text-sky-900">{message || "Processing…"}</p>}
      {extracted && <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3"><h3 className="mb-2 font-semibold">Original uploaded evidence</h3>
          {previewUrl ? <img src={previewUrl} alt="Original payment proof" className="max-h-[560px] w-full rounded-lg bg-white object-contain" /> :
            <div className="rounded-lg bg-white p-4 text-sm text-slate-600">PDF uploaded. Preview is available from the secured evidence file.</div>}
          <p className="mt-2 text-xs text-slate-500">This screenshot is evidence only; it does not independently prove settlement.</p>
        </div>
        <div className="space-y-3 rounded-xl border border-slate-200 p-4">
          <div><h3 className="font-semibold">Detected transaction details</h3><p className="text-xs text-slate-500">Not detected values are deliberately left blank. Confidence is a heuristic from the matching OCR pattern, not a probability of payment authenticity.</p></div>
          <label className={labelClass}>Amount (₹)<input type="number" min="0.01" step="0.01" value={amount} onChange={e=>setAmount(e.target.value)} placeholder="Not detected" className={fieldClass}/><span className="text-xs text-slate-500">{confidence("amount")}</span></label>
          <label className={labelClass}>Paid to / receiver name<input value={receiver} onChange={e=>setReceiver(e.target.value)} placeholder="Not detected" className={fieldClass}/><span className="text-xs text-slate-500">{confidence("receiver_name")}</span></label>
          <label className={labelClass}>Receiver UPI ID<input value={receiverUpi} onChange={e=>setReceiverUpi(e.target.value)} placeholder="Not detected" className={fieldClass}/><span className="text-xs text-slate-500">{confidence("receiver_upi_id")}</span></label>
          <label className={labelClass}>Payer UPI ID (optional)<input value={payerUpi} onChange={e=>setPayerUpi(e.target.value)} placeholder="Not detected" className={fieldClass}/><span className="text-xs text-slate-500">{confidence("payer_upi_id")}</span></label>
          <label className={labelClass}>Transaction ID / UTR<input value={reference} onChange={e=>setReference(e.target.value)} placeholder="Not detected" className={fieldClass}/><span className="text-xs text-slate-500">{confidence("reference")}</span></label>
          <label className={labelClass}>Transaction date<input type="date" value={occurredOn} onChange={e=>setOccurredOn(e.target.value)} className={fieldClass}/><span className="text-xs text-slate-500">{confidence("date")}</span></label>
          <label className={labelClass}>Payment status<select value={status} onChange={e=>setStatus(e.target.value)} className={fieldClass}><option value="">Not detected</option><option value="success">Successful (unverified)</option><option value="pending">Pending</option><option value="failed">Failed</option></select><span className="text-xs text-slate-500">{confidence("transaction_status")}</span></label>
          <p className="text-xs text-slate-500">Payment app / bank: {extracted.payment_app === "unknown" ? "Not detected" : extracted.payment_app}</p>
          {extracted.notes.length > 0 && <ul className="list-disc space-y-1 pl-5 text-xs text-amber-800">{extracted.notes.map((note,i)=><li key={i}>{note}</li>)}</ul>}
          <button type="button" onClick={() => void saveReview()} disabled={reviewBusy || busy} className="w-full rounded-lg bg-ledger px-4 py-3 font-semibold text-white disabled:opacity-60">{reviewBusy ? "Saving review…" : "Save details for approval"}</button>
        </div>
      </div>}
      {message && !busy && <p role="status" aria-live="polite" className={`rounded-lg p-3 text-sm ${messageType === "error" ? "border border-amber-200 bg-amber-50 text-amber-900" : "border border-emerald-200 bg-emerald-50 text-emerald-800"}`}>{message}</p>}
      <p className="border-t border-slate-100 pt-3 text-xs text-slate-500">Free OCR only · no OpenAI key or paid OCR subscription · no upload is automatically posted as an expense.</p>
    </div>
  </section>;
}
