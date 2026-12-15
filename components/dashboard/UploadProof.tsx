"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { extensionFor, sha256Hex, validateProofFile } from "@/lib/files";
import { getExtractionProvider } from "@/lib/ocr";
import { failedExtraction } from "@/lib/ocr/browser";

type Phase = "idle" | "checking" | "uploading" | "reading" | "saving";
const phaseText: Record<Phase, string> = { idle: "", checking: "Checking file…", uploading: "Uploading securely…", reading: "Reading payment details…", saving: "Preparing review…" };

/**
 * Choosing a file starts everything: private upload, automatic reading, then the review screen.
 * There is no Scan button. Nothing is recorded as an expense until a person confirms the details.
 */
export default function UploadProof({ businessId }: { businessId: string }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const busy = phase !== "idle";

  async function handle(file: File) {
    setError("");
    const problem = validateProofFile(file);
    if (problem) { setError(problem); return; }
    const supabase = createClient();
    let storedPath: string | null = null;
    try {
      setPhase("checking");
      const [{ data: { user }, error: authError }, hash] = await Promise.all([supabase.auth.getUser(), sha256Hex(file)]);
      if (authError || !user) throw new Error("Your session ended. Reload the page and try again.");
      const { data: dup } = await supabase.from("expense_intake").select("id, status").eq("business_id", businessId).eq("file_sha256", hash)
        .in("status", ["pending_ai_review", "needs_user_review", "approved"]).maybeSingle();
      if (dup) {
        setPhase("idle");
        setError(dup.status === "approved" ? "This exact screenshot was already recorded. It was not uploaded again." : "This screenshot was already uploaded and is waiting for review.");
        if (dup.status !== "approved") router.push(`/dashboard/review/${dup.id}`);
        return;
      }

      setPhase("uploading");
      const id = crypto.randomUUID();
      const path = `${businessId}/intake/${id}.${extensionFor(file.type)}`;
      const { error: upErr } = await supabase.storage.from("screenshots").upload(path, file, { contentType: file.type, upsert: false });
      if (upErr) throw new Error("The upload did not go through. Check your connection and try again.");
      storedPath = path;
      const { error: insErr } = await supabase.from("expense_intake").insert({
        id, business_id: businessId, uploaded_by: user.id, document_type: "upi", storage_path: path, original_filename: file.name.slice(0, 200),
        mime_type: file.type, file_size: file.size, file_sha256: hash, status: "pending_ai_review",
      });
      if (insErr) {
        if (insErr.code === "23505") throw new Error("This exact screenshot is already in the system.");
        throw new Error("The file was uploaded but could not be saved for review. Please try again.");
      }
      storedPath = null; // now owned by the intake row

      setPhase("reading");
      const provider = await getExtractionProvider();
      let extracted;
      try { extracted = await provider.extract(file, { mimeType: file.type, onProgress: setProgress }); }
      catch (e) { extracted = failedExtraction(e instanceof Error ? e.message : "Unexpected error."); }

      setPhase("saving");
      const { error: updErr } = await supabase.from("expense_intake")
        .update({ extracted_data: extracted, document_type: extracted.document_type, ocr_engine: extracted.engine, status: "needs_user_review" })
        .eq("id", id);
      if (updErr) console.error("Could not store extracted details:", updErr.message);
      router.push(`/dashboard/review/${id}`);
    } catch (e) {
      if (storedPath) await supabase.storage.from("screenshots").remove([storedPath]);
      setPhase("idle");
      setError(e instanceof Error ? e.message : "Something went wrong. Please try again.");
    } finally {
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <p className="text-xs font-semibold uppercase tracking-widest text-ledger">Payment proof</p>
      <h2 className="mt-1 text-xl font-semibold">Upload a payment screenshot or receipt</h2>
      <p className="mt-1 text-sm text-slate-600">Pick a UPI, bank or receipt image. The amount, receiver, UPI ID and reference are read automatically, then shown for you to confirm.</p>
      <label className={`mt-4 flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-8 text-center ${busy ? "border-teal-300 bg-teal-50" : "border-slate-300 bg-slate-50 hover:border-teal-500"}`}>
        <span className="text-base font-semibold text-ink">{busy ? phaseText[phase] : "Tap to choose a screenshot"}</span>
        <span className="mt-1 text-xs text-slate-500">{busy ? (progress || "Please keep this page open.") : "JPG, PNG, WEBP or PDF · up to 10 MB"}</span>
        {busy && <span aria-hidden className="mt-3 h-1.5 w-40 overflow-hidden rounded-full bg-teal-100"><span className="block h-full w-1/2 animate-pulse rounded-full bg-ledger" /></span>}
        <input ref={inputRef} type="file" disabled={busy} accept="image/jpeg,image/png,image/webp,application/pdf" className="sr-only"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void handle(f); }} />
      </label>
      {error && <p role="alert" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{error}</p>}
      <p className="mt-3 text-xs text-slate-500">Free on-device reading · files are stored privately for your team only · nothing is recorded until you confirm.</p>
    </section>
  );
}
