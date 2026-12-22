// Timecode: opens a Stripe Checkout page for one session pack. Needs the secret STRIPE_SECRET_KEY.
// Prices are found by lookup key (timecode_50, timecode_100, timecode_250), so test and live need no code change.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json", ...CORS } });
const SITE = "https://timecodelog.com";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const SB = Deno.env.get("SUPABASE_URL")!, ANON = Deno.env.get("SUPABASE_ANON_KEY")!, SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const who = await fetch(SB + "/auth/v1/user", { headers: { apikey: ANON, Authorization: req.headers.get("Authorization") || "" } });
    if (!who.ok) return json({ error: "not_signed_in" }, 401);
    const user = await who.json();
    const b = await req.json().catch(() => ({}));
    const n = Number(b.sessions);
    if (![50, 100, 250].includes(n)) return json({ error: "bad_pack" }, 400);
    if (b.consent !== true) return json({ error: "consent_needed" }, 400);
    const paid = await fetch(`${SB}/rest/v1/rpc/is_paid`, { method: "POST", headers: { apikey: SVC, Authorization: "Bearer " + SVC, "Content-Type": "application/json" }, body: JSON.stringify({ uid: user.id }) });
    if (!paid.ok || (await paid.json()) !== true) return json({ error: "not_available" }, 403);
    const key = Deno.env.get("STRIPE_SECRET_KEY");
    if (!key) return json({ error: "no_key" }, 500);

    const sh = { Authorization: "Bearer " + key, "Stripe-Version": "2026-09-30.endive" };
    const pr = await fetch(`https://api.stripe.com/v1/prices?active=true&limit=1&lookup_keys[]=timecode_${n}`, { headers: sh });
    const price = pr.ok ? (await pr.json()).data?.[0]?.id : null;
    if (!price) { console.error("price lookup failed", pr.status); return json({ error: "stripe_error" }, 502); }
    const form = new URLSearchParams({
      mode: "payment",
      // UK only: cards (with Apple Pay and Google Pay), always charged in pounds
      "allowed_payment_method_types[0]": "card", "adaptive_pricing[enabled]": "false",
      "line_items[0][price]": price, "line_items[0][quantity]": "1",
      client_reference_id: user.id, customer_email: user.email || "",
      "metadata[app]": "timecode", "metadata[user_id]": user.id, "metadata[sessions]": String(n), "metadata[consent_at]": new Date().toISOString(),
      success_url: SITE + "/?paid={CHECKOUT_SESSION_ID}", cancel_url: SITE + "/",
    });
    const r = await fetch("https://api.stripe.com/v1/checkout/sessions", { method: "POST", headers: { ...sh, "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString() });
    if (!r.ok) { console.error("checkout failed", r.status, (await r.json().catch(() => ({})))?.error?.code); return json({ error: "stripe_error" }, 502); }
    return json({ url: (await r.json()).url });
  } catch (_e) { return json({ error: "server_error" }, 500); }
});
