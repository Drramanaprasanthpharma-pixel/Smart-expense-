// Supabase Edge Function. Schedule every minute (see README). Claims due outbox rows,
// emails them through Resend, logs every attempt, retries with backoff, never touches expenses.
import { createClient } from "jsr:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const MAX_ATTEMPTS = 6;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

Deno.serve(async () => {
  const { data: rows, error } = await sb.rpc("claim_outbox", { p_limit: 20 });
  if (error) return new Response(error.message, { status: 500 });
  let sent = 0, failed = 0;
  for (const row of rows ?? []) {
    const p = row.payload;
    try {
      let link = "";
      if (p.screenshot_path) {
        const { data } = await sb.storage.from("screenshots").createSignedUrl(p.screenshot_path, 60 * 60 * 24 * 7);
        if (data?.signedUrl) link = `<p><a href="${esc(data.signedUrl)}">View original screenshot</a> (link expires in 7 days)</p>`;
      }
      const lines = (p.breakdown ?? []).map((b: any) => `<li>${esc(b.partner)}: ${esc(b.percent)}% (₹${esc(b.amount)})</li>`).join("");
      const html = `<h2>${esc(p.business_name)}: expense #${esc(p.expense_no)}</h2>
<p><b>₹${esc(p.amount)}</b> for ${esc(p.description)}</p>
<ul><li>Category: ${esc(p.category || "Uncategorised")}</li><li>Date: ${esc(p.expense_date)}</li>
<li>Paid by: ${esc(p.paid_by)}</li><li>Paid to: ${esc(p.paid_to || "Not recorded")}</li>
<li>Reference: ${esc(p.reference_id || "None")}</li><li>Notes: ${esc(p.notes || "None")}</li></ul>
<p>Sharing</p><ul>${lines}</ul>${link}
<p style="color:#666">Based on a payment screenshot recorded by a partner. It is not independently verified.</p>`;
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${Deno.env.get("RESEND_API_KEY")}`, "Content-Type": "application/json", "Idempotency-Key": row.id },
        body: JSON.stringify({ from: Deno.env.get("EMAIL_FROM"), to: [row.recipient_email], subject: `${p.business_name}: ₹${p.amount} expense #${p.expense_no}`, html }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.message ?? `Resend ${res.status}`);
      await sb.from("email_delivery_logs").insert({ outbox_id: row.id, status: "sent", provider_id: body.id });
      await sb.from("notification_outbox").update({ status: "sent", last_error: null }).eq("id", row.id);
      sent++;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const giveUp = row.attempts >= MAX_ATTEMPTS;
      await sb.from("email_delivery_logs").insert({ outbox_id: row.id, status: "error", error: msg });
      await sb.from("notification_outbox").update({
        status: giveUp ? "failed" : "pending", last_error: msg,
        next_attempt_at: new Date(Date.now() + 2 ** row.attempts * 60_000).toISOString(),
      }).eq("id", row.id);
      failed++;
    }
  }
  return Response.json({ sent, failed });
});
