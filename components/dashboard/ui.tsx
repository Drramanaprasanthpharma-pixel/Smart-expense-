import type { Confidence } from "@/lib/ocr/types";

export const inr = (n: number | string) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(Number(n));

const tone: Record<Confidence, string> = {
  high: "bg-emerald-50 text-emerald-800 border-emerald-200",
  medium: "bg-amber-50 text-amber-800 border-amber-200",
  low: "bg-red-50 text-red-700 border-red-200",
};
const label: Record<Confidence, string> = { high: "High confidence", medium: "Check this", low: "Low confidence" };

export function ConfidenceBadge({ confidence, edited }: { confidence?: Confidence; edited?: boolean }) {
  if (edited) return <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-800">Edited by you</span>;
  if (!confidence) return <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-600">Not detected</span>;
  return <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${tone[confidence]}`}>{label[confidence]}</span>;
}

const statusStyles: Record<string, string> = {
  pending_ai_review: "bg-slate-100 text-slate-700",
  needs_user_review: "bg-amber-50 text-amber-800",
  approved: "bg-emerald-50 text-emerald-800",
  rejected: "bg-red-50 text-red-700",
  failed: "bg-red-50 text-red-700",
};
const statusText: Record<string, string> = {
  pending_ai_review: "Reading…", needs_user_review: "Needs review", approved: "Approved", rejected: "Rejected", failed: "Failed",
};
export function StatusPill({ status }: { status: string }) {
  return <span className={`rounded-full px-2 py-1 text-xs font-semibold ${statusStyles[status] ?? "bg-slate-100 text-slate-700"}`}>{statusText[status] ?? status}</span>;
}
