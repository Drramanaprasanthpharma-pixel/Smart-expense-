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
  const tesseractUrl = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
  await loadScript(tesseractUrl);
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
        chunks.push(result.data.text);
        canvas.width = 0; canvas.height = 0;
      }
      if (pdf.numPages > pageLimit) chunks.push(`[Only the first ${pageLimit} pages were scanned. Review remaining pages manually.]`);
      return chunks.join("\n\n");
    }
    onProgress("Reading screenshot…");
    const result = await worker.recognize(file);
    return result.data.text;
  } finally {
    if (worker) await worker.terminate();
  }
}

export default function FinancialIntake({ businessId }: { businessId: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<(typeof TYPES)[number]["value"]>("upi");
  const [purpose, setPurpose] = useState("");
  const [amount, setAmount] = useState("");
  const [occurredOn, setOccurredOn] = useState(new Date().toISOString().slice(0, 10));
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState<"success" | "error">("success");

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) { setMessageType("error"); setMessage("Choose a screenshot, bill, invoice or receipt first."); return; }
    if (file.size > 10 * 1024 * 1024) { setMessageType("error"); setMessage("File must be 10 MB or smaller."); return; }
    const allowed = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
    if (!allowed.includes(file.type)) { setMessageType("error"); setMessage("Upload a JPG, PNG, WEBP or PDF file."); return; }
    setBusy(true); setMessage("");
    const supabase = createClient();
    let uploadedPath: string | null = null;
    let intakeId: string | null = null;
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) throw new Error("Your session expired. Sign in again.");
      const { error: readinessError } = await supabase.from("expense_intake").select("id").limit(1);
      if (readinessError) {
        if (readinessError.code === "42P01" || readinessError.message.includes("expense_intake")) {
          throw new Error("Upload setup is not finished yet. Apply database migration 0004_expense_intake.sql first. No file was uploaded.");
        }
        throw new Error(`Could not verify upload setup: ${readinessError.message}`);
      }
      const id = crypto.randomUUID(); intakeId = id;
      const extension = file.name.split(".").pop()?.toLowerCase() || "bin";
      const path = `${businessId}/intake/${id}.${extension}`;
      const { error: uploadError } = await supabase.storage.from("screenshots").upload(path, file, { contentType: file.type, upsert: false });
      if (uploadError) throw new Error(`File upload failed: ${uploadError.message}`);
      uploadedPath = path;
      const { error: rowError } = await supabase.from("expense_intake").insert({
        id, business_id: businessId, uploaded_by: user.id, document_type: kind,
        storage_path: path, original_filename: file.name, mime_type: file.type,
        file_size: file.size, status: "pending_ai_review",
        user_notes: purpose.trim() || null, user_amount: amount ? Number(amount) : null,
        user_transaction_date: occurredOn || null,
      });
      if (rowError) throw new Error(`File uploaded, but the review record could not be saved: ${rowError.message}`);
      uploadedPath = null;

      let ocrText = "";
      try {
        ocrText = await readDocumentWithOcr(file, setMessage);
        const extracted = buildFinancialOcrResult(ocrText);
        const { error: updateError } = await supabase.from("expense_intake")
          .update({ extracted_data: extracted, status: "needs_user_review" })
          .eq("id", id).eq("business_id", businessId);
        if (updateError) throw new Error(`OCR finished, but extracted details could not be saved: ${updateError.message}`);
        const count = extracted.amount_candidates.length;
        setMessageType("success");
        setMessage(count === 1
          ? `Text scanned. One amount candidate found: ₹${extracted.amount_candidates[0]}. Please verify all details before approval.`
          : `Text scanned. ${count} amount candidates found. Please choose the correct amount during review.`);
      } catch (ocrError) {
        const failure = { engine: "tesseract.js", ocr_status: "failed", error: errorMessage(ocrError), review_required: true, notes: ["OCR was unavailable. Enter the transaction details manually."] };
        await supabase.from("expense_intake").update({ extracted_data: failure, status: "needs_user_review" }).eq("id", id).eq("business_id", businessId);
        setMessageType("error");
        setMessage(`Your file is safely uploaded, but automatic text reading did not finish: ${errorMessage(ocrError)} You can still review and enter details manually.`);
      }
      setFile(null); setPurpose(""); setAmount("");
      if (inputRef.current) inputRef.current.value = "";
    } catch (error) {
      if (uploadedPath) {
        const { error: cleanupError } = await supabase.storage.from("screenshots").remove([uploadedPath]);
        if (cleanupError) console.error("Could not clean up failed intake upload:", cleanupError.message);
      }
      setMessageType("error");
      setMessage(errorMessage(error));
    } finally { setBusy(false); }
  }

  const fieldClass = "mt-1 block w-full rounded-lg border border-slate-300 bg-white p-3 text-base text-slate-900 placeholder:text-slate-400 focus:border-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-100";
  const labelClass = "block text-sm font-semibold text-slate-800";

  return <section className="rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-sm">
    <div className="mb-4"><p className="text-xs font-semibold uppercase tracking-widest text-ledger">Free on-device OCR</p><h2 className="mt-1 text-xl font-semibold text-slate-900">Upload payment proof</h2><p className="mt-1 text-sm text-slate-600">Read text from UPI screenshots, bank transfers, bills, invoices and cash receipts. The file is stored privately; OCR runs in your browser. Every result requires your review.</p></div>
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={labelClass}>Document type<select value={kind} onChange={e => setKind(e.target.value as typeof kind)} className={fieldClass}>{TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>
        <label className={labelClass}>Payment / bill date<input type="date" value={occurredOn} onChange={e => setOccurredOn(e.target.value)} className={fieldClass} /></label>
      </div>
      <label className={labelClass}>Upload file<input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={e => setFile(e.target.files?.[0] ?? null)} required className="mt-1 block w-full rounded-lg border border-dashed border-slate-300 bg-white p-3 text-sm font-normal text-slate-800 file:mr-3 file:rounded-md file:border-0 file:bg-teal-50 file:px-3 file:py-2 file:font-semibold file:text-teal-800" /><span className="mt-1 block text-xs font-normal text-slate-500">JPG, PNG, WEBP or PDF · maximum 10 MB. PDF scanning reads up to the first 3 pages.</span></label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={labelClass}>Amount (optional)<input inputMode="decimal" type="number" min="0.01" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} placeholder="OCR will suggest candidates" className={fieldClass} /></label>
        <label className={labelClass}>What was this for? (optional)<input value={purpose} onChange={e => setPurpose(e.target.value)} maxLength={240} placeholder="e.g. Medicine stock purchase" className={fieldClass} /></label>
      </div>
      <div className="flex flex-wrap items-center gap-3"><button type="submit" disabled={busy || !file} className="rounded-lg bg-ledger px-5 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Processing…" : "Upload and scan"}</button>{file && <span className="break-all text-xs text-slate-500">{file.name}</span>}</div>
      {message && <p role="status" aria-live="polite" className={`rounded-lg p-3 text-sm ${messageType === "error" ? "border border-amber-200 bg-amber-50 text-amber-900" : "border border-emerald-200 bg-emerald-50 text-emerald-800"}`}>{message}</p>}
    </form>
    <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">Free OCR only · no OpenAI API key or API credits required · AI approval rule: review required · Partner allocation rule: custom. No upload is automatically posted as an expense.</p>
  </section>;
}
