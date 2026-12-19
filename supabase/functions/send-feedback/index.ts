// Match Logger: stores a feedback message and, when configured, emails it to the owner.
// Secrets for the email (optional): RESEND_API_KEY and FEEDBACK_TO. Without them the message is still saved
// in the feedback table. SUPABASE_URL and SUPABASE_ANON_KEY are automatic.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", ...CORS } });
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const SB = Deno.env.get("SUPABASE_URL")!;
    const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
    const auth = req.headers.get("Authorization") || "";
    const who = await fetch(SB + "/auth/v1/user", { headers: { apikey: ANON, Authorization: auth } });
    if (!who.ok) return json({ error: "not_signed_in" }, 401);
    const user = await who.json();

    const b = await req.json();
    const message = String(b.message || "").trim();
    if (!message || message.length > 500) return json({ error: "bad_message" }, 400);

    const rest = { apikey: ANON, Authorization: auth, "Content-Type": "application/json" };
    // at most 5 messages an hour per account
    const since = new Date(Date.now() - 3600_000).toISOString();
    const c = await fetch(`${SB}/rest/v1/feedback?select=id&created_at=gte.${encodeURIComponent(since)}`, { headers: rest });
    if (c.ok && (await c.json()).length >= 5) return json({ error: "too_many" }, 429);

    const ins = await fetch(`${SB}/rest/v1/feedback`, {
      method: "POST",
      headers: { ...rest, Prefer: "return=minimal" },
      body: JSON.stringify({ message, email: user.email || "" }),
    });
    if (!ins.ok) return json({ error: "save_failed" }, 500);
    
    let emailed = false, status = "no email secrets set";
    const key = Deno.env.get("RESEND_API_KEY"), to = Deno.env.get("FEEDBACK_TO");
    if (key && to) {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: "Match Logger <onboarding@resend.dev>",
          to: [to],
          reply_to: user.email || undefined,
          subject: "Match Logger feedback from " + (user.email || "an AP"),
          html: `<p style="white-space:pre-wrap;font:15px/1.5 sans-serif">${esc(message)}</p><p style="color:#777;font:13px sans-serif">From ${esc(user.email || "unknown")}</p>`,
        }),
      });
      emailed = r.ok;
      status = r.ok ? "sent" : "resend " + r.status + ": " + (await r.text()).slice(0, 300);
    }
    // note the outcome on the newest row of this account so the owner can see it in the table
    await fetch(`${SB}/rest/v1/feedback?user_id=eq.${user.id}&message=eq.${encodeURIComponent(message)}&created_at=gte.${encodeURIComponent(since)}`, {
      method: "PATCH", headers: { ...rest, Prefer: "return=minimal" }, body: JSON.stringify({ email_status: status }),
    });
    return json({ ok: true, emailed });
  } catch (_e) {
    return json({ error: "server_error" }, 500);
  }
});
