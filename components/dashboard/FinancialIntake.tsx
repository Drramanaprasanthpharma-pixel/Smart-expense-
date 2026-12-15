"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { createClient } from "@/lib/supabase/client";
import { parsePaymentText, type ParsedPayment } from "@/lib/ocr/parse";
import { confirmIntakeAction, rejectIntakeAction } from "@/app/dashboard/finance-actions";

const TYPES = [
  { value: "upi", label: "UPI payment screenshot" },
  { value: "bank_transfer", label: "Bank transfer screenshot" },
  { value: "invoice", label: "Bill or invoice" },
  { value: "cash_receipt", label: "Cash payment receipt" },
] as const;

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
};

type TesseractWorker = {
  recognize: (image: HTMLCanvasElement | File) => Promise<{ data: { text: string } }>;
  terminate: () => Promise<void>;
};
type TesseractApi = {
  createWorker: (lang: string, oem: number, options: Record<string, unknown>) => Promise<TesseractWorker>;
};
type PdfDocument = {
  numPages: number;
  getPage: (n: number) => Promise<{
    getViewport: (opts: { scale: number }) => { width: number; height: number };
    render: (opts: { canvasContext: CanvasRenderingContext2D; viewport: { width: number; height: number } }) => { promise: Promise<void> };
  }>;
};
type PdfApi = {
  getDocument: (opts: { data: ArrayBuffer }) => { promise: Promise<PdfDocument> };
  GlobalWorkerOptions: { workerSrc: string };
};
declare global {
  interface Window {
    Tesseract?: TesseractApi;
    pdfjsLib?: PdfApi;
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Unexpected error. Please try again.";
}

function loadScript(src: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[data-sbf-src="${src}"]`);
    if (existing?.dataset.loaded === "true") {
      resolve();
      return;
    }
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("Could not load the OCR library.")), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.dataset.sbfSrc = src;
    script.onload = () => {
      script.dataset.loaded = "true";
      resolve();
    };
    script.onerror = () => {
      script.remove();
      reject(new Error("Could not load the OCR library. Check your connection and retry."));
    };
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
        if (event.status === "recognizing text" && typeof event.progress === "number") {
          onProgress(`Reading document… ${Math.round(event.progress * 100)}%`);
        }
      },
    });
    if (file.type !== "application/pdf") {
      onProgress("Reading screenshot…");
      const result = await worker.recognize(file);
      return result.data.text;
    }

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
      const viewport = page.getViewport({ scale: 1.8 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not prepare the PDF page.");
      await page.render({ canvasContext: context, viewport }).promise;
      chunks.push((await worker.recognize(canvas)).data.text);
      canvas.width = 0;
      canvas.height = 0;
    }
    return chunks.join("\n\n");
  } finally {
    if (worker) await worker.terminate();
  }
}

async function sha256(file: File) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function normalizeDateCandidate(value: string) {
  const dmy = value.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  const named = value.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\.?[,]?\s+(\d{4})$/);
  if (named) {
    const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const month = months.indexOf(named[2].slice(0, 3).toLowerCase());
    if (month >= 0) return `${named[3]}-${String(month + 1).padStart(2, "0")}-${named[1].padStart(2, "0")}`;
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : "";
}

function extractedPayment(row: IntakeRow): ParsedPayment {
  const data = row.extracted_data ?? {};
  const amountCandidates = Array.isArray(data.amountCandidates)
    ? data.amountCandidates.filter((item): item is number => typeof item === "number")
    : Array.isArray(data.amount_candidates)
      ? data.amount_candidates.map(Number).filter(Number.isFinite)
      : undefined;
  const status = data.status === "success" || data.status === "failed" || data.status === "pending"
    ? data.status
    : data.transaction_status === "success" || data.transaction_status === "failed" || data.transaction_status === "pending"
      ? data.transaction_status
      : undefined;
  const source = data.source === "gpay" || data.source === "phonepe" || data.source === "paytm" ||
    data.source === "whatsapp" || data.source === "bank"
    ? data.source
    : data.payment_app === "gpay" || data.payment_app === "phonepe" || data.payment_app === "paytm" ||
      data.payment_app === "whatsapp" || data.payment_app === "bank"
      ? data.payment_app
      : "unknown";
  return {
    amount: typeof data.amount === "number"
      ? data.amount
      : row.user_amount ?? (amountCandidates?.length === 1 ? amountCandidates[0] : undefined),
    amountCandidates,
    status,
    source,
    referenceId: typeof data.referenceId === "string"
      ? data.referenceId
      : Array.isArray(data.reference_candidates) && data.reference_candidates.length === 1
        ? String(data.reference_candidates[0])
        : undefined,
    googleTransactionId: typeof data.googleTransactionId === "string" ? data.googleTransactionId : undefined,
    bankAccount: typeof data.bankAccount === "string" ? data.bankAccount : undefined,
    accountLast4: typeof data.accountLast4 === "string" ? data.accountLast4 : undefined,
    upiId: typeof data.upiId === "string"
      ? data.upiId
      : typeof data.receiver_upi_id === "string" ? data.receiver_upi_id : undefined,
    payerUpiId: typeof data.payerUpiId === "string"
      ? data.payerUpiId
      : typeof data.payer_upi_id === "string" ? data.payer_upi_id : undefined,
    paidTo: typeof data.paidTo === "string"
      ? data.paidTo
      : typeof data.receiver_name === "string" ? data.receiver_name : undefined,
    paidBy: typeof data.paidBy === "string"
      ? data.paidBy
      : typeof data.payer_name === "string" ? data.payer_name : undefined,
    paidAt: typeof data.paidAt === "string"
      ? data.paidAt
      : Array.isArray(data.date_candidates) && data.date_candidates.length === 1
        ? normalizeDateCandidate(String(data.date_candidates[0]))
        : row.user_transaction_date ?? undefined,
    bankOrApp: typeof data.bankOrApp === "string"
      ? data.bankOrApp
      : typeof data.payment_app === "string" && data.payment_app !== "unknown"
        ? data.payment_app
        : undefined,
    purpose: typeof data.purpose === "string" ? data.purpose : row.user_notes ?? undefined,
    evidence: "screenshot_unverified",
    missing: Array.isArray(data.missing) ? data.missing.filter((item): item is string => typeof item === "string") : [],
  };
}

function ReviewCard({
  row,
  businessId,
  uploadedBy,
}: {
  row: IntakeRow;
  businessId: string;
  uploadedBy: string;
}) {
  const parsed = extractedPayment(row);
  const aiMetaValue = row.extracted_data?.ai_extraction;
  const aiMeta = aiMetaValue && typeof aiMetaValue === "object"
    ? aiMetaValue as Record<string, unknown>
    : null;
  const aiConfidence = aiMeta?.field_confidence && typeof aiMeta.field_confidence === "object"
    ? aiMeta.field_confidence as Record<string, number>
    : null;
  const date = parsed.paidAt?.slice(0, 10) || row.user_transaction_date || "";
  const datetime = parsed.paidAt?.slice(0, 16) || "";
  const [status, setStatus] = useState(parsed.status ?? "failed");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  const fieldClass = "mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-900 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-100";

  function confirm(formData: FormData) {
    setMessage("");
    startTransition(async () => {
      try {
        const result = await confirmIntakeAction(formData);
        setMessage(result.message);
      } catch (error) {
        setMessage(errorMessage(error));
      }
    });
  }

  function reject(formData: FormData) {
    setMessage("");
    startTransition(async () => {
      try {
        const result = await rejectIntakeAction(formData);
        setMessage(result.message);
      } catch (error) {
        setMessage(errorMessage(error));
      }
    });
  }

  return (
    <article className="rounded-2xl border border-amber-200 bg-amber-50/40 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-semibold text-slate-900">{row.original_filename}</p>
          <p className="mt-1 text-xs text-slate-500">Uploaded by {uploadedBy} · {new Date(row.created_at).toLocaleString("en-IN")}</p>
        </div>
        <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900">Confirmation required</span>
      </div>
      {aiMeta ? (
        <div className="mt-3 rounded-lg border border-teal-100 bg-white/80 px-3 py-2">
          <p className="text-xs font-semibold text-teal-800">
            {aiMeta.status === "completed"
              ? "AI vision scan completed · confidence by field"
              : "AI vision scan unavailable · local OCR details shown"}
          </p>
          {aiMeta.status === "completed" && aiConfidence && (
            <div className="mt-2 flex flex-wrap gap-2">
              {Object.entries(aiConfidence).map(([field, score]) => (
                <span key={field} className="rounded-full bg-slate-100 px-2 py-1 text-[11px] text-slate-700">
                  {field}: {Math.round(score * 100)}%
                </span>
              ))}
            </div>
          )}
          {typeof aiMeta.error === "string" && (
            <p className="mt-1 text-xs text-amber-800">{aiMeta.error}</p>
          )}
        </div>
      ) : null}
      {parsed.missing.length > 0 && (
        <p className="mt-3 rounded-lg bg-white/80 px-3 py-2 text-xs text-amber-900">
          OCR could not confirm: {parsed.missing.join(", ")}. Correct these fields before saving.
        </p>
      )}
      <form action={confirm} className="mt-4 grid gap-3 sm:grid-cols-2">
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="intakeId" value={row.id} />
        <input type="hidden" name="storagePath" value={row.storage_path} />
        <label className="text-xs font-semibold text-slate-700">Amount (₹)<input name="amount" required min="0.01" step="0.01" type="number" defaultValue={parsed.amount ?? ""} className={fieldClass} /></label>
        <label className="text-xs font-semibold text-slate-700">Transaction status<select name="status" value={status} onChange={event => setStatus(event.target.value as typeof status)} className={fieldClass}><option value="success">Successful</option><option value="pending">Pending / processing</option><option value="failed">Failed / rejected</option></select></label>
        <label className="text-xs font-semibold text-slate-700">Transaction date<input name="transactionDate" required type="date" defaultValue={date} className={fieldClass} /></label>
        <label className="text-xs font-semibold text-slate-700">Transaction date & time<input name="transactionDatetime" type="datetime-local" defaultValue={datetime} className={fieldClass} /></label>
        <label className="text-xs font-semibold text-slate-700">Sender name<input name="senderName" defaultValue={parsed.paidBy ?? ""} className={fieldClass} /></label>
        <label className="text-xs font-semibold text-slate-700">Receiver name<input name="receiverName" defaultValue={parsed.paidTo ?? ""} className={fieldClass} /></label>
        <label className="text-xs font-semibold text-slate-700">UPI ID / payment identifier<input name="upiId" defaultValue={parsed.upiId ?? ""} className={fieldClass} /></label>
        <label className="text-xs font-semibold text-slate-700">UPI transaction ID / UTR<input name="transactionId" defaultValue={parsed.referenceId ?? ""} className={fieldClass} /></label>
        <label className="text-xs font-semibold text-slate-700">Google transaction ID<input name="googleTransactionId" defaultValue={parsed.googleTransactionId ?? ""} className={fieldClass} /></label>
        <label className="text-xs font-semibold text-slate-700">Bank / payment app<input name="bankOrApp" defaultValue={parsed.bankOrApp ?? ""} className={fieldClass} /></label>
        <label className="text-xs font-semibold text-slate-700">Bank account / last digits<input name="bankAccount" defaultValue={parsed.bankAccount ?? parsed.accountLast4 ?? ""} className={fieldClass} /></label>
        <label className="text-xs font-semibold text-slate-700">Payment source<select name="source" defaultValue={parsed.source} className={fieldClass}><option value="unknown">Other</option><option value="gpay">Google Pay</option><option value="phonepe">PhonePe</option><option value="paytm">Paytm</option><option value="whatsapp">WhatsApp</option><option value="bank">Bank app</option><option value="cash">Cash</option></select></label>
        <label className="text-xs font-semibold text-slate-700 sm:col-span-2">Description<input name="description" required maxLength={240} defaultValue={parsed.purpose ?? "Payment from proof"} className={fieldClass} /></label>
        <label className="text-xs font-semibold text-slate-700 sm:col-span-2">Notes<textarea name="notes" rows={2} defaultValue={parsed.purpose ?? ""} className={fieldClass} /></label>
        <div className="flex flex-wrap gap-3 sm:col-span-2">
          <button disabled={pending || status !== "success"} className="rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50">Confirm & record</button>
          <button formAction={reject} disabled={pending} className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50">Reject proof</button>
        </div>
      </form>
      {message && <p role="status" className="mt-3 text-sm font-medium text-slate-700">{message}</p>}
    </article>
  );
}

export default function FinancialIntake({
  businessId,
  initialItems,
  memberNames,
}: {
  businessId: string;
  initialItems: IntakeRow[];
  memberNames: Record<string, string>;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<(typeof TYPES)[number]["value"]>("upi");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [messageType, setMessageType] = useState<"success" | "error">("success");
  const [items, setItems] = useState(initialItems);

  useEffect(() => setItems(initialItems), [initialItems]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      setMessageType("error");
      setMessage("File must be 10 MB or smaller.");
      return;
    }
    if (!["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(file.type)) {
      setMessageType("error");
      setMessage("Upload a JPG, PNG, WEBP or PDF file.");
      return;
    }

    setBusy(true);
    setMessage("");
    const supabase = createClient();
    let uploadedPath: string | null = null;
    try {
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) throw new Error("Your session expired. Sign in again.");

      const hash = await sha256(file);
      const duplicate = await supabase.from("expense_intake")
        .select("id")
        .eq("business_id", businessId)
        .eq("screenshot_sha256", hash)
        .maybeSingle();
      if (duplicate.error) throw new Error("Could not verify this screenshot for duplicates.");
      if (duplicate.data) throw new Error("This payment screenshot has already been submitted.");

      let parsed: ParsedPayment = {
        source: "unknown",
        evidence: "screenshot_unverified",
        missing: ["amount", "status", "referenceId", "paidAt", "paidTo", "paidBy", "upiId", "bankOrApp"],
      };
      let ocrText = "";
      let ocrErrorMessage: string | null = null;
      let aiExtraction: Record<string, unknown> | null = null;

      // Local OCR is a helpful second opinion, not a prerequisite for AI vision.
      try {
        ocrText = await readDocumentWithOcr(file, setMessage);
        parsed = parsePaymentText(ocrText);
      } catch (ocrError) {
        ocrErrorMessage = errorMessage(ocrError);
      }

      setMessage("Analysing the original proof with AI vision…");
      try {
        const aiForm = new FormData();
        aiForm.append("file", file);
        aiForm.append("ocrText", ocrText);
        const aiResponse = await fetch("/api/financial-intake/interpret", { method: "POST", body: aiForm });
        const aiPayload = await aiResponse.json() as {
          fields?: Partial<ParsedPayment> & { googleTransactionId?: string | null; bankAccount?: string | null; accountLast4?: string | null };
          field_confidence?: Record<string, number>;
          model?: string;
          error?: string;
        };
        if (!aiResponse.ok || !aiPayload.fields) {
          aiExtraction = { provider: "openai", status: "unavailable", error: aiPayload.error ?? "AI extraction is not configured." };
        } else {
          const aiFields = aiPayload.fields;
          parsed = {
            ...parsed,
            ...aiFields,
            amount: typeof aiFields.amount === "number" && aiFields.amount > 0 ? aiFields.amount : parsed.amount,
            status: aiFields.status ?? parsed.status,
            source: aiFields.source && aiFields.source !== "unknown" ? aiFields.source : parsed.source,
            referenceId: aiFields.referenceId || parsed.referenceId,
            googleTransactionId: aiFields.googleTransactionId || parsed.googleTransactionId,
            bankAccount: aiFields.bankAccount || parsed.bankAccount,
            accountLast4: aiFields.accountLast4 || parsed.accountLast4,
            upiId: aiFields.upiId || parsed.upiId,
            payerUpiId: aiFields.payerUpiId || parsed.payerUpiId,
            paidTo: aiFields.paidTo || parsed.paidTo,
            paidBy: aiFields.paidBy || parsed.paidBy,
            paidAt: typeof aiFields.paidAt === "string" && aiFields.paidAt ? aiFields.paidAt : parsed.paidAt,
            bankOrApp: aiFields.bankOrApp || parsed.bankOrApp,
            purpose: aiFields.purpose || parsed.purpose,
            evidence: "screenshot_unverified",
            missing: Array.isArray(aiFields.missing) ? aiFields.missing : parsed.missing,
          };
          aiExtraction = {
            provider: "openai",
            model: aiPayload.model ?? "gpt-4.1-mini",
            status: "completed",
            field_confidence: aiPayload.field_confidence ?? {},
            googleTransactionId: aiFields.googleTransactionId ?? null,
            bankAccount: aiFields.bankAccount ?? null,
            accountLast4: aiFields.accountLast4 ?? null,
            review_required: true,
          };
        }
      } catch (aiError) {
        aiExtraction = { provider: "openai", status: "unavailable", error: errorMessage(aiError) };
      }

      if (ocrErrorMessage && aiExtraction?.status !== "completed") {
        setMessageType("error");
        setMessage(`Both automatic readers need attention. OCR: ${ocrErrorMessage}. AI: ${String(aiExtraction?.error ?? "unavailable")}. You can still enter details manually.`);
      }

      const id = crypto.randomUUID();
      const extension = file.name.split(".").pop()?.toLowerCase() || "bin";
      const path = `${businessId}/intake/${id}.${extension}`;
      const { error: uploadError } = await supabase.storage.from("screenshots").upload(path, file, {
        contentType: file.type,
        upsert: false,
      });
      if (uploadError) throw new Error(`File upload failed: ${uploadError.message}`);
      uploadedPath = path;

      const { error: rowError } = await supabase.from("expense_intake").insert({
        id,
        business_id: businessId,
        uploaded_by: user.id,
        document_type: kind,
        storage_path: path,
        original_filename: file.name,
        mime_type: file.type,
        file_size: file.size,
        status: "needs_user_review",
        screenshot_sha256: hash,
        extracted_data: {
          ...parsed,
          engine: "tesseract.js",
          ocr_status: parsed.missing.length ? "needs_review" : "completed",
          review_required: true,
          ai_extraction: aiExtraction,
        },
      });
      if (rowError) throw new Error(`The review record could not be saved: ${rowError.message}`);
      const { error: ocrAuditError } = await supabase.from("expense_intake_audit").insert({
        intake_id: id,
        business_id: businessId,
        actor: user.id,
        action: "ocr_saved",
        payload: {
          engine: "tesseract.js",
          fields_detected: Object.keys(parsed).filter(key => parsed[key as keyof ParsedPayment] !== undefined),
          notes: parsed.missing,
        },
      });
      if (ocrAuditError) console.error("Could not record OCR audit:", ocrAuditError.message);
      const { error: auditError } = await supabase.from("expense_intake_audit").insert({
        intake_id: id,
        business_id: businessId,
        actor: user.id,
        action: "uploaded",
        payload: {
          filename: file.name,
          mime_type: file.type,
          size: file.size,
          document_type: kind,
        },
      });
      if (auditError) console.error("Could not record intake upload audit:", auditError.message);

      uploadedPath = null;
      setItems(current => [{
        id,
        storage_path: path,
        original_filename: file.name,
        document_type: kind,
        status: "needs_user_review",
        created_at: new Date().toISOString(),
        uploaded_by: user.id,
        extracted_data: { ...parsed, ocr_status: parsed.missing.length ? "needs_review" : "completed", ai_extraction: aiExtraction },
        user_amount: null,
        user_notes: null,
        user_transaction_date: null,
      }, ...current]);
      setMessageType("success");
      const aiReady = aiExtraction?.status === "completed";
      const aiFallback = typeof aiExtraction?.error === "string" ? ` AI unavailable: ${aiExtraction.error}` : "";
      setMessage(parsed.amount
        ? `${aiReady ? "AI scan complete" : "OCR scan complete"}: ₹${parsed.amount.toLocaleString("en-IN")} detected. Verify every field before recording.${aiFallback}`
        : `${aiReady ? "AI analysis" : "OCR scan"} completed. Verify or enter the payment details before recording.${aiFallback}`);
      setFile(null);
      if (inputRef.current) inputRef.current.value = "";
    } catch (error) {
      if (uploadedPath) {
        const { error: cleanupError } = await supabase.storage.from("screenshots").remove([uploadedPath]);
        if (cleanupError) console.error("Failed intake cleanup:", cleanupError.message);
      }
      setMessageType("error");
      setMessage(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const fieldClass = "mt-1 block w-full rounded-lg border border-slate-200 bg-white px-3 py-3 text-sm text-slate-900 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-100";

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-5">
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-teal-700">Payment proof scanner</p>
          <h2 className="mt-1 text-xl font-bold text-slate-950">Upload & verify payment</h2>
          <p className="mt-1 text-sm leading-6 text-slate-600">OCR reads Google Pay, PhonePe, Paytm, bank and other UPI screenshots locally. Nothing is posted until you confirm it.</p>
        </div>
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm font-semibold text-slate-800">Document type<select value={kind} onChange={event => setKind(event.target.value as typeof kind)} className={fieldClass}>{TYPES.map(type => <option key={type.value} value={type.value}>{type.label}</option>)}</select></label>
          <label className="text-sm font-semibold text-slate-800">Screenshot or PDF<input ref={inputRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf" required onChange={event => setFile(event.target.files?.[0] ?? null)} className="mt-1 block w-full rounded-lg border border-dashed border-slate-300 bg-slate-50 p-3 text-sm font-normal text-slate-700 file:mr-3 file:rounded-md file:border-0 file:bg-teal-50 file:px-3 file:py-2 file:font-semibold file:text-teal-800" /></label>
          <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
            <button disabled={busy || !file} className="rounded-lg bg-teal-700 px-5 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-800 disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Reading proof…" : "Upload & scan"}</button>
            <span className="text-xs text-slate-500">JPG, PNG, WEBP or PDF · 10 MB maximum</span>
          </div>
          {message && <p role="status" className={`sm:col-span-2 rounded-lg px-3 py-2.5 text-sm ${messageType === "error" ? "bg-amber-50 text-amber-900" : "bg-emerald-50 text-emerald-800"}`}>{message}</p>}
        </form>
      </section>

      <section>
        <div className="mb-3 flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-500">Review queue</p>
            <h2 className="mt-1 text-xl font-bold text-slate-950">Confirm extracted details</h2>
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">{items.length} pending</span>
        </div>
        <div className="space-y-4">
          {items.map(item => <ReviewCard key={item.id} row={item} businessId={businessId} uploadedBy={memberNames[item.uploaded_by] ?? "Team member"} />)}
          {!items.length && <p className="rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-sm text-slate-500">No payment proofs await review.</p>}
        </div>
      </section>
    </div>
  );
}
