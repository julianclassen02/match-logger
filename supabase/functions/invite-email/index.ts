// Timecode: emails people who have no account yet about an invite to a group, or a log shared with them.
// Who may send, who still needs an email and the daily limits are decided in the database (claim_invite_emails).
// The answer never says whether an address has an account. Secret: RESEND_API_KEY.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", ...CORS } });
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// Names are typed by users: anything that looks like a web or email address is not repeated in an email.
const safe = (s: string, other: string) => {
  const t = s.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]/g, " ").replace(/\s+/g, " ").trim().slice(0, 90);
  return !t || /\/\/|@|www\.|[\p{L}\d-]\.[\p{L}]{2,}/iu.test(t) ? other : t;
};
const SITE = "https://timecodelog.com/";

function letter(to: string, by: string, kind: string, name: string) {
  const link = SITE + "#join=" + encodeURIComponent(to), log = kind === "log";
  const title = log ? `${by} shared a log with you` : `${by} invited you to ${name || "a group"}`;
  const about = "Create an account with this email address to see " + (log ? "the log." : "the logs shared in the group.");
  return {
    from: "Timecode <no-reply@timecodelog.com>",
    to: [to],
    subject: title,
    text: `${title}\n\n${about}\n\n${link}`,
    html: `<div style="background:#f6f6f5;padding:32px 16px;font-family:'IBM Plex Sans',-apple-system,'Segoe UI',Arial,sans-serif;color:#191919">
  <div style="max-width:440px;margin:0 auto;background:#ffffff;border:1px solid #e2e2df;border-radius:12px;padding:32px 28px">
    <img src="${SITE}icons/icon-512.png" width="56" height="56" alt="Timecode" style="display:block;width:56px;height:56px;margin:0 auto;border:0;border-radius:12px">
    <h1 style="font-size:20px;line-height:1.3;font-weight:600;text-align:center;margin:24px 0 8px">${esc(log ? title : `${by} invited you to join a group`)}</h1>
    <p style="font-size:15px;line-height:1.55;color:#5e5e5a;text-align:center;margin:0 0 24px">${about}</p>
    <a href="${esc(link)}" style="display:block;background:#f7ae2b;color:#1a1100;text-decoration:none;font-size:16px;font-weight:600;text-align:center;padding:14px;border-radius:8px">Create account</a>
  </div>
</div>`,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const SB = Deno.env.get("SUPABASE_URL")!, ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
    const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, KEY = Deno.env.get("RESEND_API_KEY");
    const who = await fetch(SB + "/auth/v1/user", { headers: { apikey: ANON, Authorization: req.headers.get("Authorization") || "" } });
    if (!who.ok) return json({ error: "not_signed_in" }, 401);
    const user = await who.json(), ref = String((await req.json()).id || "");
    if (!/^[0-9a-f-]{36}$/i.test(ref)) return json({ error: "bad_id" }, 400);
    if (!KEY) return json({ error: "no_email_key" }, 500);

    const admin = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" };
    const state = async (): Promise<{ left: number; waiting: number } | null> => {
      const q = await fetch(`${SB}/rest/v1/rpc/invite_mail_state`, { method: "POST", headers: admin, body: JSON.stringify({ ref_id: ref, uid: user.id }) });
      return q.ok ? await q.json() : null;
    };
    const before = await state();
    const c = await fetch(`${SB}/rest/v1/rpc/claim_invite_emails`, { method: "POST", headers: admin, body: JSON.stringify({ ref_id: ref, uid: user.id }) });
    if (!c.ok) return json({ error: "not_allowed" }, 403);
    const rows: { id: string; email: string; kind: string; title: string; by_name: string }[] = await c.json();
    if (rows.length) {
      const r = await fetch("https://api.resend.com/emails/batch", {
        method: "POST",
        headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", "x-batch-validation": "permissive" },
        body: JSON.stringify(rows.map((x) => letter(x.email, safe(x.by_name, "Someone"), x.kind, safe(x.title, "")))),
      });
      if (!r.ok) {
        console.error("resend", r.status, (await r.text()).slice(0, 300));
        // not sent: free them so the next invite tries again
        await fetch(`${SB}/rest/v1/invite_emails?id=in.(${rows.map((x) => x.id).join(",")})`, { method: "DELETE", headers: admin });
        return json({ error: "send_failed" }, 502);
      }
    }
    // At the limit the sender is told so whoever they invited, which gives away nothing about the address.
    const after = await state();
    const limit = before && before.left <= 0 ? "all" : after && after.left <= 0 && after.waiting > 0 ? (rows.length ? "some" : "all") : undefined;
    return json({ ok: true, limit });
  } catch (_e) {
    return json({ error: "server_error" }, 500);
  }
});
