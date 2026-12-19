// Match Logger: usage figures. Admins (admins table) get estimated API spend in USD, imports left and per-user counts,
// and can reset the balance after a top-up. Everyone else gets only their own imports used this month against the monthly cap.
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
    const isAdmin = a.ok && (await a.json()).length > 0;
    const cfg = (await (await fetch(`${SB}/rest/v1/admin_config?select=*&id=eq.1`, { headers: h })).json())[0];
    const n = new Date(), monthStart = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1)).toISOString();
    const resets = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 1)).toISOString();
    if (!isAdmin) {
      const used = (await (await fetch(`${SB}/rest/v1/lineup_reads?select=id&user_id=eq.${user.id}&created_at=gte.${encodeURIComponent(monthStart)}`, { headers: h })).json()).length;
      return json({ ok: true, admin: false, used, limit: Number(cfg.monthly_limit), resets });
    }

    const b = await req.json().catch(() => ({}));
    if (b.action === "set_balance") {
      const bal = Number(b.balance_usd);
      if (!isFinite(bal) || bal < 0 || bal > 100000) return json({ error: "bad_balance" }, 400);
      await fetch(`${SB}/rest/v1/admin_config?id=eq.1`, {
        method: "PATCH", headers: { ...h, Prefer: "return=minimal" },
        body: JSON.stringify({ balance_usd: bal, topup_usd: Math.max(Number(cfg.topup_usd) || 0, bal), balance_set_at: new Date().toISOString() }),
      });
    }
    if (b.action === "set_balance") Object.assign(cfg, (await (await fetch(`${SB}/rest/v1/admin_config?select=*&id=eq.1`, { headers: h })).json())[0]);
    const rows: { email: string; created_at: string; cost_usd: number }[] =
      await (await fetch(`${SB}/rest/v1/lineup_reads?select=email,created_at,cost_usd&order=created_at.desc&limit=10000`, { headers: h })).json();
    const since = rows.filter((r) => r.created_at >= cfg.balance_set_at);
    const spent = since.reduce((t, r) => t + Number(r.cost_usd), 0) ; 
    const recent = rows.slice(0, 20);
    const avg = recent.length ? recent.reduce((t, r) => t + Number(r.cost_usd), 0) / recent.length : 0.02;
    const remaining = Math.max(0, Number(cfg.balance_usd) - spent);
    const week = Date.now() - 7 * 86400_000;
    const users: Record<string, { email: string; reads: number; week: number; cost: number }> = {};
    for (const r of rows) {
      const u = (users[r.email || "unknown"] ||= { email: r.email || "unknown", reads: 0, week: 0, cost: 0 });
      u.reads++; u.cost += Number(r.cost_usd);
      if (Date.parse(r.created_at) >= week) u.week++;
    }
    return json({
      ok: true, admin: true, limit: Number(cfg.monthly_limit),
      balance_usd: Number(cfg.balance_usd), topup_usd: Number(cfg.topup_usd) || Number(cfg.balance_usd), balance_set_at: cfg.balance_set_at,
      spent_usd: spent, remaining_usd: remaining, avg_cost_usd: avg,
      imports_left: avg > 0 ? Math.floor(remaining / avg) : null,
      imports_since: since.length, imports_total: rows.length,
      users: Object.values(users).sort((x, y) => y.reads - x.reads),
    });
  } catch (_e) {
    return json({ error: "server_error" }, 500);
  }
});
