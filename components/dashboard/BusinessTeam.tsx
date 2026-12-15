"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/client";

export default function BusinessTeam({ businessId }: { businessId: string }) {
  const [inviteUrl, setInviteUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function createInvite() {
    setBusy(true); setMessage("");
    try {
      const supabase = createClient();
      const { data: { user }, error: authError } = await supabase.auth.getUser();
      if (authError || !user) throw new Error("Your session expired. Sign in again.");
      const token = Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2,"0")).join("");
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
      const tokenHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,"0")).join("");
      const { error } = await supabase.rpc("create_business_invitation", {
        p_business: businessId, p_token_hash: tokenHash,
        p_expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      });
      if (error) throw new Error(error.message);
      const url = `${window.location.origin}/join/${token}`;
      setInviteUrl(url);
      setMessage("Invitation created. It can be used once and expires in 7 days.");
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not create invitation."); }
    finally { setBusy(false); }
  }
  return <section className="rounded-xl border border-slate-200 bg-white p-4">
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="font-semibold">Business team</h2><p className="text-sm text-slate-500">All partners can invite another authenticated member. Business membership still protects financial records.</p></div>
      <button type="button" disabled={busy} onClick={() => void createInvite()} className="rounded-lg border border-teal-700 px-3 py-2 text-sm font-semibold text-teal-800 disabled:opacity-50">{busy ? "Creating…" : "Invite a partner"}</button>}
    </div>
    {inviteUrl && <div className="mt-3 space-y-2"><label className="block text-xs font-medium text-slate-600">Share this secure one-time link</label><input readOnly value={inviteUrl} className="w-full rounded-lg border border-slate-300 p-2 text-xs"/><button type="button" onClick={() => void navigator.clipboard.writeText(inviteUrl)} className="rounded-lg bg-slate-100 px-3 py-2 text-sm font-medium">Copy invitation link</button></div>}
    {message && <p role="status" className="mt-2 text-sm text-slate-600">{message}</p>}
  </section>;
}
