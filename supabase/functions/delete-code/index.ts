// Timecode: emails the 6-digit code that deleting an account needs. The password is checked here first.
// The limits (one a minute, 5 a day) and the hashed code live in the database (save_delete_code). Secret: RESEND_API_KEY.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", ...CORS } });
const SITE = "https://timecodelog.com/";

function letter(to: string, code: string) {
  const title = "Delete your Timecode account", about = "Enter this code in Timecode to delete your account. It works for 15 minutes.";
  const foot = "If this wasn't you, change your password. Nothing is deleted unless the code is entered.";
  return {
    from: "Timecode <no-reply@timecodelog.com>",
    to: [to],
    subject: title,
    text: `${title}\n\n${about}\n\n${code}\n\n${foot}`,
    html: `<div style="background:#f6f6f5;padding:32px 16px;font-family:'IBM Plex Sans',-apple-system,'Segoe UI',Arial,sans-serif;color:#191919">
  <div style="max-width:440px;margin:0 auto;background:#ffffff;border:1px solid #e2e2df;border-radius:12px;padding:32px 28px">
    <img src="${SITE}icons/icon-512.png" width="56" height="56" alt="Timecode" style="display:block;width:56px;height:56px;margin:0 auto;border:0;border-radius:12px">
    <h1 style="font-size:20px;line-height:1.3;font-weight:600;text-align:center;margin:24px 0 8px">Delete your account</h1>
    <p style="font-size:15px;line-height:1.55;color:#5e5e5a;text-align:center;margin:0 0 24px">${about}</p>
    <div style="background:#f6f6f5;border:1px solid #e2e2df;border-radius:8px;padding:16px;font-family:'IBM Plex Mono',Menlo,Consolas,monospace;font-size:30px;line-height:1.2;font-weight:600;letter-spacing:6px;text-indent:6px;text-align:center">${code}</div>
    <p style="font-size:13px;line-height:1.55;color:#8a8a86;text-align:center;margin:24px 0 0">${foot}</p>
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
    const user = await who.json(), password = String((await req.json()).password || "");
    if (!password || !user.email) return json({ error: "wrong_password" });
    if (!KEY) return json({ error: "send_failed" });
    const ok = await fetch(SB + "/auth/v1/token?grant_type=password", {
      method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ email: user.email, password }),
    });
    if (ok.status === 429) return json({ error: "wait" });
    const s = await ok.json().catch(() => ({}));
    if (!ok.ok || !s.user || s.user.id !== user.id) return json({ error: "wrong_password" });
    // that check signed in once more: end that extra login again
    await fetch(SB + "/auth/v1/logout?scope=local", { method: "POST", headers: { apikey: ANON, Authorization: `Bearer ${s.access_token}` } }).catch(() => {});

    const n = new Uint32Array(1);
    do crypto.getRandomValues(n); while (n[0] >= 4294000000);
    const code = String(n[0] % 1000000).padStart(6, "0");
    const admin = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" };
    const c = await fetch(`${SB}/rest/v1/rpc/save_delete_code`, { method: "POST", headers: admin, body: JSON.stringify({ uid: user.id, code }) });
    const state = c.ok ? await c.json() : "failed";
    if (state !== "ok") return json({ error: state });
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST", headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" }, body: JSON.stringify(letter(user.email, code)),
    });
    if (!r.ok) {
      console.error("resend", r.status, (await r.text()).slice(0, 300));
      await fetch(`${SB}/rest/v1/delete_codes?user_id=eq.${user.id}`, { method: "DELETE", headers: admin });
      return json({ error: "send_failed" });
    }
    return json({ ok: true });
  } catch (_e) {
    return json({ error: "server_error" }, 500);
  }
});
