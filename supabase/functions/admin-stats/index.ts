// Match Logger: usage counter for the admin account only (listed in the admins table).
// Returns estimated API spend, imports left, and per-user counts. Can also reset the balance after a top-up.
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
    const SB = Deno.env.get("SUPABASE_URL")!;
    const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
    const SVC = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const who = await fetch(SB + "/auth/v1/user", { headers: { apikey: ANON, Authorization: req.headers.get("Authorization") || "" } });
    if (!who.ok) return json({ error: "not_signed_in" }, 401);
    const user = await who.json();
    const h = { apikey: SVC, Authorization: "Bearer " + SVC, "Content-Type": "application/json" };
    const email = String(user.email || "").toLowerCase();
    const a = await fetch(`${SB}/rest/v1/admins?select=email&email=eq.${encodeURIComponent(email)}`, { headers: h });
    if (!a.ok || !(await a.json()).length) return json({ error: "not_admin" }, 403);

    const b = await req.json().catch(() => ({}));
    if (b.action === "set_balance") {
      const bal = Number(b.balance_gbp);
      if (!isFinite(bal) || bal < 0 || bal > 100000) return json({ error: "bad_balance" }, 400);
      await fetch(`${SB}/rest/v1/admin_config?id=eq.1`, {
        method: "PATCH", headers: { ...h, Prefer: "return=minimal" },
        body: JSON.stringify({ balance_gbp: bal, balance_set_at: new Date().toISOString() }),
      });
    }
    const cfg = (await (await fetch(`${SB}/rest/v1/admin_config?select=*&id=eq.1`, { headers: h })).json())[0];
    const rows: { email: string; created_at: string; cost_usd: number }[] =
      await (await fetch(`${SB}/rest/v1/lineup_reads?select=email,created_at,cost_usd&order=created_at.desc&limit=10000`, { headers: h })).json();
    const rate = Number(cfg.usd_per_gbp) || 1.3;
    const since = rows.filter((r) => r.created_at >= cfg.balance_set_at);
    const spent = since.reduce((t, r) => t + Number(r.cost_usd), 0) / rate;
    const recent = rows.slice(0, 20);
    const avg = recent.length ? recent.reduce((t, r) => t + Number(r.cost_usd), 0) / recent.length / rate : 0.03;
    const remaining = Math.max(0, Number(cfg.balance_gbp) - spent);
    const week = Date.now() - 7 * 86400_000;
    const users: Record<string, { email: string; reads: number; week: number; cost: number }> = {};
    for (const r of rows) {
      const u = (users[r.email || "unknown"] ||= { email: r.email || "unknown", reads: 0, week: 0, cost: 0 });
      u.reads++; u.cost += Number(r.cost_usd) / rate;
      if (Date.parse(r.created_at) >= week) u.week++;
    }
    return json({
      ok: true,
      balance_gbp: Number(cfg.balance_gbp), balance_set_at: cfg.balance_set_at,
      spent_gbp: spent, remaining_gbp: remaining, avg_cost_gbp: avg,
      imports_left: avg > 0 ? Math.floor(remaining / avg) : null,
      imports_since: since.length, imports_total: rows.length,
      users: Object.values(users).sort((x, y) => y.reads - x.reads),
    });
  } catch (_e) {
    return json({ error: "server_error" }, 500);
  }
});
