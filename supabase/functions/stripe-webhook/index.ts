// Timecode: adds sessions once Stripe has been paid, and removes them after a full refund.
// Called by Stripe, and by the app when the buyer comes back. The message itself is never trusted: only the id is
// read from it, and the payment is looked up at Stripe with our own key. That is why no signing secret is needed.
// Deploy with JWT verification off. Adding the same payment twice has no effect (stripe_session_id is unique).
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", ...CORS } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const SB = Deno.env.get("SUPABASE_URL")!, SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, key = Deno.env.get("STRIPE_SECRET_KEY");
    if (!key) return json({ error: "no_key" }, 500);
    const h = { apikey: SVC, Authorization: "Bearer " + SVC, "Content-Type": "application/json" };
    const stripe = (path: string) => fetch("https://api.stripe.com/v1/" + path, { headers: { Authorization: "Bearer " + key } });
    const ev = await req.json().catch(() => ({}));
    const id = String(ev?.data?.object?.id || "");

    if (/^cs_[A-Za-z0-9_]+$/.test(id)) {
      const r = await stripe("checkout/sessions/" + id);
      if (r.status === 404) return json({ ok: false });
      if (!r.ok) return json({ error: "stripe_error" }, 502);
      const s = await r.json(), n = Number(s.metadata?.sessions);
      if (s.metadata?.app !== "timecode" || s.payment_status !== "paid" || ![50, 100, 250].includes(n)) return json({ ok: false });
      const start = new Date(s.created * 1000), end = new Date(start);
      end.setUTCFullYear(end.getUTCFullYear() + 1);
      const ins = await fetch(`${SB}/rest/v1/session_packs?on_conflict=stripe_session_id`, {
        method: "POST", headers: { ...h, Prefer: "resolution=ignore-duplicates,return=minimal" },
        body: JSON.stringify({ user_id: s.metadata.user_id, sessions: n, source: "purchase", stripe_session_id: s.id, payment_intent: s.payment_intent, amount_pence: s.amount_total, consent_at: s.metadata.consent_at || null, expires_at: end.toISOString() }),
      });
      if (!ins.ok) { console.error("pack insert failed", ins.status); return json({ error: "save_failed" }, 500); }  // Stripe tries again
      return json({ ok: true, sessions: n });
    }
    if (/^ch_[A-Za-z0-9_]+$/.test(id)) {
      const r = await stripe("charges/" + id);
      if (!r.ok) return json({ error: "stripe_error" }, r.status === 404 ? 200 : 502);
      const c = await r.json();
      if (c.refunded === true && c.payment_intent) {
        const u = await fetch(`${SB}/rest/v1/session_packs?payment_intent=eq.${encodeURIComponent(c.payment_intent)}&refunded_at=is.null`, { method: "PATCH", headers: { ...h, Prefer: "return=minimal" }, body: JSON.stringify({ refunded_at: new Date().toISOString() }) });
        if (!u.ok) return json({ error: "save_failed" }, 500);
      }
      return json({ ok: true });
    }
    return json({ ok: true });
  } catch (_e) { return json({ error: "server_error" }, 500); }
});
