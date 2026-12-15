"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createInviteAction, linkEmailAction, renameMeAction, revokeInviteAction } from "@/app/dashboard/team/actions";

interface Invite { id: string; max_uses: number; use_count: number; expires_at: string; revoked_at: string | null; created_at: string }
const box = "rounded-xl border border-slate-200 bg-white p-4";
const input = "mt-1 block w-full rounded-lg border border-slate-300 bg-white p-3 text-base text-slate-900";

export default function TeamPanel({ businessId, isOwner, isGuest, myName, invites, teamFull }: { businessId: string; isOwner: boolean; isGuest: boolean; myName: string; invites: Invite[]; teamFull: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [code, setCode] = useState("");
  const [link, setLink] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [name, setName] = useState(myName);
  const [email, setEmail] = useState("");
  const [uses, setUses] = useState(1);
  const [hours, setHours] = useState(72);

  const flash = (m: string, e = "") => { setMsg(m); setErr(e); };
  const status = (i: Invite) => i.revoked_at ? "Revoked" : new Date(i.expires_at) < new Date() ? "Expired" : i.use_count >= i.max_uses ? "Used" : "Active";

  return (
    <div className="space-y-5">
      {err && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{err}</p>}
      {msg && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{msg}</p>}

      <section className={box}>
        <h2 className="font-semibold">Your name</h2>
        <p className="text-sm text-slate-600">Shown to your team as the uploader and reviewer.</p>
        <div className="mt-2 flex gap-2"><input value={name} maxLength={80} onChange={e => setName(e.target.value)} className={input} aria-label="Your name" />
          <button disabled={pending} onClick={() => start(async () => { const r = await renameMeAction(name); if (r.ok) { flash("Name saved."); router.refresh(); } else flash("", r.error); })} className="mt-1 rounded-lg bg-ledger px-4 font-medium text-white">Save</button></div>
      </section>

      {isOwner && (
        <section className={box}>
          <h2 className="font-semibold">Invite a team member</h2>
          <p className="text-sm text-slate-600">Create a one-time code and send it to your partner. They open the link, enter their name, and see the same dashboard. The code works only for the number of people and days you choose.</p>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <label className="text-sm font-medium">People it can add<select value={uses} onChange={e => setUses(Number(e.target.value))} className={input}><option value={1}>1 person</option><option value={2}>2 people</option><option value={3}>3 people</option></select></label>
            <label className="text-sm font-medium">Valid for<select value={hours} onChange={e => setHours(Number(e.target.value))} className={input}><option value={24}>1 day</option><option value={72}>3 days</option><option value={168}>7 days</option></select></label>
          </div>
          <button disabled={pending || teamFull} onClick={() => start(async () => {
            const r = await createInviteAction(businessId, uses, hours);
            if (r.ok) { setCode(r.code); setLink(`${window.location.origin}/join?code=${r.code}`); flash(""); router.refresh(); } else flash("", r.error);
          })} className="mt-3 w-full rounded-lg bg-ledger px-4 py-3 font-medium text-white disabled:opacity-50">{teamFull ? "Team is full" : pending ? "Creating…" : "Create invitation"}</button>
          {code && (
            <div className="mt-4 space-y-2 rounded-lg border border-teal-200 bg-teal-50 p-3">
              <p className="text-xs text-teal-900">Copy this now. For security it cannot be shown again.</p>
              <p className="select-all break-all font-mono text-xl font-bold tracking-wider">{code}</p>
              <div className="flex flex-wrap gap-2">
                <button onClick={() => { void navigator.clipboard?.writeText(link); flash("Invitation link copied."); }} className="rounded-lg border border-teal-700 bg-white px-3 py-2 text-sm font-medium text-teal-800">Copy link</button>
                <a href={`https://wa.me/?text=${encodeURIComponent(`Join our business on Smart Business Finance: ${link}`)}`} target="_blank" rel="noreferrer" className="rounded-lg border border-teal-700 bg-white px-3 py-2 text-sm font-medium text-teal-800">Share on WhatsApp</a>
              </div>
            </div>
          )}
          {invites.length > 0 && (
            <ul className="mt-4 divide-y divide-slate-100 text-sm">
              {invites.map(i => (
                <li key={i.id} className="flex items-center justify-between gap-3 py-2">
                  <span>{status(i)} · used {i.use_count}/{i.max_uses} · {status(i) === "Active" ? "expires" : "created"} {new Date(status(i) === "Active" ? i.expires_at : i.created_at).toLocaleDateString("en-IN")}</span>
                  {status(i) === "Active" && <button disabled={pending} onClick={() => start(async () => { const r = await revokeInviteAction(i.id); if (r.ok) { flash("Invitation revoked."); router.refresh(); } else flash("", r.error); })} className="text-red-700">Revoke</button>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {isGuest && (
        <section className={box}>
          <h2 className="font-semibold">Keep access to this business</h2>
          <p className="text-sm text-slate-600">You are in a temporary guest session tied to this browser. Link your email so you can get back in from another device or after clearing browser data. We will send a confirmation link; after confirming, use “Forgot password” on the sign-in page to choose a password. Your business data stays as it is.</p>
          <div className="mt-2 flex gap-2"><input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com" className={input} aria-label="Email" />
            <button disabled={pending} onClick={() => start(async () => { const r = await linkEmailAction(email); if (r.ok) flash("Check your inbox and click the confirmation link."); else flash("", r.error); })} className="mt-1 rounded-lg border border-ledger px-4 font-medium text-ledger">Link</button></div>
        </section>
      )}
    </div>
  );
}
