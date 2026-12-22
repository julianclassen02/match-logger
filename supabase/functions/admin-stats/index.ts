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
      const mine: { session_id: string }[] = await (await fetch(`${SB}/rest/v1/lineup_reads?select=session_id&user_id=eq.${user.id}&created_at=gte.${encodeURIComponent(monthStart)}`, { headers: h })).json();
      const used = new Set(mine.map((r) => r.session_id)).size;
      // paid plans: null for accounts that are not on them, so the app keeps the old view
      const cr = await fetch(`${SB}/rest/v1/rpc/credits_for`, { method: "POST", headers: h, body: JSON.stringify({ uid: user.id }) });
      const credits = cr.ok ? await cr.json() : null;
      return json({ ok: true, admin: false, used, limit: Number(cfg.monthly_limit), resets, ...(credits ? { credits } : {}) });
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
    const rows: { email: string; created_at: string; cost_usd: number; session_id: string }[] =
      await (await fetch(`${SB}/rest/v1/lineup_reads?select=email,created_at,cost_usd,session_id&order=created_at.desc&limit=10000`, { headers: h })).json();
    // Everything is counted per session (one match), however many screenshot reads it took.
    type Sess = { email: string; first: string; cost: number };
    const sess = new Map<string, Sess>();
    for (const r of rows) {
      const k = r.session_id || r.created_at;
      const x = sess.get(k);
      if (x) { x.cost += Number(r.cost_usd); if (r.created_at < x.first) x.first = r.created_at; }
      else sess.set(k, { email: r.email || "unknown", first: r.created_at, cost: Number(r.cost_usd) });
    }
    const all = [...sess.values()].sort((x, y) => (x.first < y.first ? 1 : -1));
    const spent = rows.filter((r) => r.created_at >= cfg.balance_set_at).reduce((t, r) => t + Number(r.cost_usd), 0);
    const since = all.filter((x) => x.first >= cfg.balance_set_at);
    const recent = all.slice(0, 20);
    const avg = recent.length ? recent.reduce((t, x) => t + x.cost, 0) / recent.length : 0.02;
    const remaining = Math.max(0, Number(cfg.balance_usd) - spent);
    const week = Date.now() - 7 * 86400_000;
    const users: Record<string, { email: string; reads: number; week: number; cost: number }> = {};
    for (const x of all) {
      const u = (users[x.email] ||= { email: x.email, reads: 0, week: 0, cost: 0 });
      u.reads++; u.cost += x.cost;
      if (Date.parse(x.first) >= week) u.week++;
    }
    return json({
      ok: true, admin: true, limit: Number(cfg.monthly_limit),
      balance_usd: Number(cfg.balance_usd), topup_usd: Number(cfg.topup_usd) || Number(cfg.balance_usd), balance_set_at: cfg.balance_set_at,
      spent_usd: spent, remaining_usd: remaining, avg_cost_usd: avg,
      imports_left: avg > 0 ? Math.floor(remaining / avg) : null,
      imports_since: since.length, imports_total: all.length,
      users: Object.values(users).sort((x, y) => y.reads - x.reads),
    });
  } catch (_e) {
    return json({ error: "server_error" }, 500);
  }
});
