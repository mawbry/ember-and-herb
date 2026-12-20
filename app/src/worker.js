// Flavor Architect account Worker.
//
// Serves /api/* (sign-in by emailed code, who am I, cloud saves, cancel Pro). Everything else is
// the static site in ./public, served by Cloudflare's asset handling.
//
// Bindings (wrangler.jsonc):
//   DB     D1 database "flavor-architect"
//   EMAIL  Cloudflare Email Service, sending from flavorarchitect.com
//   ASSETS the static site
// Secrets (set in the Cloudflare dashboard, never in this repo):
//   PRO_EMAILS              comma-separated emails that get Pro without billing (owner and testers)
//   ZYLVIE_WEBHOOK_SECRETS  comma-separated signing secrets, one per Zylvie workflow
//                           (new subscription, subscription cancellation)
//   ZYLVIE_API_KEY          optional; lets the daily check ask Zylvie for each subscription's status,
//                           and lets customers cancel from their account (needs Zylvie "money writes")
// Optional variable:
//   ZYLVIE_PRODUCT_IDS      comma-separated Zylvie product ids that count as Pro. If unset, every
//                           subscription product in the Flavor Architect store counts.
// Preview builds use their own database and set PREVIEW_ALL_PRO, so every signed-in
// account is Pro there for testing.
//
// Pro is decided here, on the server: an active Zylvie subscription for the account's
// email (kept up to date by Zylvie's webhooks and a daily status check), users.pro_until,
// or PRO_EMAILS. Cloud saves refuse anyone who isn't Pro.

const SESSION_COOKIE = "fa_session";
const SESSION_DAYS = 30;
const CODE_MINUTES = 15;
const CODE_RESEND_SECONDS = 60;
const CODES_PER_HOUR = 5;
const CODE_ATTEMPTS = 5;
const MAX_BUILD_BYTES = 32 * 1024;
const MAX_BUILDS = 2000;
const FROM = { email: "signin@flavorarchitect.com", name: "Flavor Architect" };

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, pro_until TEXT, pro_source TEXT)`,
  `CREATE TABLE IF NOT EXISTS login_codes (email TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, sent_at INTEGER NOT NULL, window_start INTEGER NOT NULL, window_count INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS builds (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, data TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS builds_user ON builds(user_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS subscriptions (id TEXT PRIMARY KEY, email TEXT NOT NULL, product_id TEXT, status TEXT NOT NULL, interval TEXT, cancel_at TEXT, canceled_at TEXT, created_at TEXT, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS subscriptions_email ON subscriptions(email)`,
];
let schemaReady = null;
function ensureSchema(env) {
  if (!schemaReady) schemaReady = env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s))).catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}

export default {
  // Daily: ask Zylvie for the status of every subscription that still counts as Pro,
  // so failed payments and anything a webhook missed are caught.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(ensureSchema(env).then(() => refreshSubscriptions(env)).catch((e) => console.error("refresh failed", e)));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      return await api(request, env, url);
    } catch (err) {
      console.error(err);
      // Preview links and local dev show the error itself, to make problems easy to trace.
      const preview = url.hostname === "localhost" || /^[a-z0-9-]+-ember-and-herb-bench\./.test(url.hostname);
      return json({ error: "Something went wrong on our side. Try again in a minute.",
        ...(preview ? { detail: String((err && err.message) || err) } : {}) }, 500);
    }
  },
};

async function api(request, env, url) {
  const { pathname } = url;
  const method = request.method;
  if (method !== "GET" && method !== "HEAD" && !sameOrigin(request, url)) return json({ error: "Bad origin" }, 403);
  await ensureSchema(env);

  if (pathname === "/api/me" && method === "GET") {
    const user = await currentUser(request, env);
    if (!user) return json({ signedIn: false, pro: false });
    return json({ signedIn: true, email: user.email, pro: await isPro(user, env) });
  }
  if (pathname === "/api/zylvie/webhook" && method === "POST") return zylvieWebhook(request, env);
  if (pathname === "/api/subscription" && (method === "GET" || method === "POST")) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "Sign in first." }, 401);
    if (method === "GET") return json(await subscriptionSummary(user, env));
    const body = await readJson(request);
    if (!body || body.action !== "cancel") return json({ error: "Unknown action." }, 400);
    return cancelSubscriptions(user, env);
  }
  if (pathname === "/api/auth/start" && method === "POST") return startSignIn(request, env);
  if (pathname === "/api/auth/verify" && method === "POST") return verifySignIn(request, env, url);
  if (pathname === "/api/auth/logout" && method === "POST") {
    const token = readCookie(request, SESSION_COOKIE);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0, url) });
  }

  if (pathname === "/api/builds" || pathname.startsWith("/api/builds/")) {
    const user = await currentUser(request, env);
    if (!user) return json({ error: "Sign in first." }, 401);
    if (!(await isPro(user, env))) return json({ error: "Cloud saves are part of Pro." }, 403);
    const id = pathname.slice("/api/builds/".length);
    if (pathname === "/api/builds" && method === "GET") return listBuilds(user, env);
    if (id && method === "PUT") return putBuild(request, user, env, id);
    if (id && method === "DELETE") {
      await env.DB.prepare("DELETE FROM builds WHERE id = ? AND user_id = ?").bind(id, user.id).run();
      return json({ ok: true });
    }
  }
  return json({ error: "Not found" }, 404);
}

// ---------- sign-in by emailed code ----------
async function startSignIn(request, env) {
  const body = await readJson(request);
  const email = normEmail(body && body.email);
  if (!email) return json({ error: "That doesn't look like an email address." }, 400);
  const now = Date.now();
  const row = await env.DB.prepare("SELECT sent_at, window_start, window_count FROM login_codes WHERE email = ?").bind(email).first();
  let windowStart = now, windowCount = 1;
  if (row) {
    if (now - row.sent_at < CODE_RESEND_SECONDS * 1000) return json({ error: "A code was just sent. Wait a minute before asking for another." }, 429);
    if (now - row.window_start < 3600 * 1000) {
      if (row.window_count >= CODES_PER_HOUR) return json({ error: "Too many codes for this address. Try again in an hour." }, 429);
      windowStart = row.window_start; windowCount = row.window_count + 1;
    }
  }
  const code = randomCode();
  await env.DB.prepare(`INSERT INTO login_codes (email, code_hash, expires_at, attempts, sent_at, window_start, window_count)
      VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6)
      ON CONFLICT(email) DO UPDATE SET code_hash = ?2, expires_at = ?3, attempts = 0, sent_at = ?4, window_start = ?5, window_count = ?6`)
    .bind(email, await sha256(`${email}:${code}`), now + CODE_MINUTES * 60 * 1000, now, windowStart, windowCount).run();
  try {
    await env.EMAIL.send({
      from: FROM,
      to: email,
      subject: `Your Flavor Architect sign-in code: ${code}`,
      text: `Your sign-in code is ${code}\n\nType it on the Flavor Architect bench to sign in. It works for ${CODE_MINUTES} minutes.\n\nIf you didn't ask for this, you can ignore this email.`,
      html: `<p>Your sign-in code is</p><p style="font-size:28px;font-weight:600;letter-spacing:4px">${code}</p><p>Type it on the Flavor Architect bench to sign in. It works for ${CODE_MINUTES} minutes.</p><p style="color:#777">If you didn't ask for this, you can ignore this email.</p>`,
    });
  } catch (err) {
    console.error("email send failed", err && err.code, err && err.message);
    await env.DB.prepare("DELETE FROM login_codes WHERE email = ?").bind(email).run();
    return json({ error: "We couldn't send the email. Check the address and try again." }, 502);
  }
  return json({ ok: true });
}

async function verifySignIn(request, env, url) {
  const body = await readJson(request);
  const email = normEmail(body && body.email);
  const code = String((body && body.code) || "").replace(/\D/g, "");
  if (!email || code.length !== 6) return json({ error: "Type the 6-digit code from the email." }, 400);
  const row = await env.DB.prepare("SELECT code_hash, expires_at, attempts FROM login_codes WHERE email = ?").bind(email).first();
  const now = Date.now();
  if (!row || row.expires_at < now) return json({ error: "That code has expired. Ask for a new one." }, 400);
  if (row.attempts >= CODE_ATTEMPTS) return json({ error: "Too many wrong tries. Ask for a new code." }, 429);
  if (!timingSafeEqual(row.code_hash, await sha256(`${email}:${code}`))) {
    await env.DB.prepare("UPDATE login_codes SET attempts = attempts + 1 WHERE email = ?").bind(email).run();
    return json({ error: "That code doesn't match. Check the email and try again." }, 400);
  }
  await env.DB.prepare("DELETE FROM login_codes WHERE email = ?").bind(email).run();

  let user = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
  if (!user) {
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO users (id, email, created_at) VALUES (?, ?, ?) ON CONFLICT(email) DO NOTHING")
      .bind(id, email, new Date().toISOString()).run();
    user = await env.DB.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
  }
  const token = randomToken();
  const maxAge = SESSION_DAYS * 86400;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ? AND expires_at < ?").bind(user.id, now),
    env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)")
      .bind(await sha256(token), user.id, now + maxAge * 1000, now),
  ]);
  return json({ signedIn: true, email: user.email, pro: await isPro(user, env) }, 200, { "set-cookie": sessionCookie(token, maxAge, url) });
}

async function currentUser(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  return env.DB.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`)
    .bind(await sha256(token), Date.now()).first();
}

async function isPro(user, env) {
  if (env.PREVIEW_ALL_PRO === "1") return true; // preview builds only (separate database)
  if (user.pro_until && Date.parse(user.pro_until) > Date.now()) return true;
  if (list(env.PRO_EMAILS).map((s) => s.toLowerCase()).includes(user.email)) return true;
  const { results } = await env.DB.prepare("SELECT status, cancel_at FROM subscriptions WHERE email = ?").bind(user.email).all();
  return results.some(subscriptionCounts);
}

// ---------- Zylvie billing ----------
// Stripe statuses that still count as paid: active, trialing (we offer no trial, but harmless),
// and past_due (Stripe is still retrying the card). A cancelled subscription keeps Pro until
// cancel_at, the end of the period already paid for.
const LIVE_STATUSES = new Set(["active", "trialing", "past_due"]);
function subscriptionCounts(row) {
  if (!LIVE_STATUSES.has(row.status)) return false;
  return !row.cancel_at || Date.parse(row.cancel_at) > Date.now();
}

async function zylvieWebhook(request, env) {
  const raw = await request.text();
  if (raw.length > 64 * 1024) return json({ error: "Too large" }, 413);
  const sig = (request.headers.get("zylvie-signature") || "").trim().toLowerCase();
  // Zylvie pings the URL when a workflow is saved and won't save it unless it gets a 200.
  // An unsigned request, or any request before the secrets are set, is answered 200 and
  // changes nothing.
  if (!sig) return json({ ok: true, ignored: "unsigned" });
  const secrets = list(env.ZYLVIE_WEBHOOK_SECRETS);
  if (!secrets.length) return json({ ok: true, ignored: "not configured" });
  const body = safeParse(raw);
  if (!body || !sig || !(await signatureMatches(raw, body, sig, secrets))) return json({ error: "Bad signature" }, 401);

  const d = body.data || {};
  if ((body.event !== "subscription" && body.event !== "cancel") || !d.subscription_id) return json({ ok: true, ignored: true });
  const productIds = list(env.ZYLVIE_PRODUCT_IDS);
  if (productIds.length && !(d.product && productIds.includes(d.product.id))) return json({ ok: true, ignored: true });
  const email = normEmail(d.buyer && d.buyer.email);
  if (!email) return json({ error: "No buyer email" }, 400);
  // A cancel event can say status "active" while carrying cancel_at; subscriptionCounts() handles that.
  await upsertSubscription(env, {
    id: String(d.subscription_id), email, product_id: d.product && d.product.id ? String(d.product.id) : null,
    status: String(d.status || (body.event === "cancel" ? "canceled" : "active")), interval: d.interval || null,
    cancel_at: d.cancel_at || null, canceled_at: d.canceled_at || null, created_at: d.created_at || null,
  });
  return json({ ok: true });
}

// Zylvie signs with HMAC-SHA1 (hex) over the JSON body. Its examples hash either the raw body
// or the body re-serialized, so both are accepted.
async function signatureMatches(raw, body, sig, secrets) {
  const candidates = [raw, JSON.stringify(body), pythonJson(body)];
  for (const secret of secrets) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
    for (const text of candidates) {
      const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
      const hex = [...new Uint8Array(mac)].map((x) => x.toString(16).padStart(2, "0")).join("");
      if (timingSafeEqual(hex, sig)) return true;
    }
  }
  return false;
}
// json.dumps() with Python's default separators and ASCII escaping, in case Zylvie signs that form.
function pythonJson(v) {
  if (v === null) return "null";
  if (Array.isArray(v)) return `[${v.map(pythonJson).join(", ")}]`;
  if (typeof v === "object") return `{${Object.entries(v).map(([k, x]) => `${pyStr(k)}: ${pythonJson(x)}`).join(", ")}}`;
  if (typeof v === "string") return pyStr(v);
  return JSON.stringify(v);
}
function pyStr(s) {
  return JSON.stringify(s).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

async function upsertSubscription(env, s) {
  await env.DB.prepare(`INSERT INTO subscriptions (id, email, product_id, status, interval, cancel_at, canceled_at, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
      ON CONFLICT(id) DO UPDATE SET email = ?2, product_id = COALESCE(?3, product_id), status = ?4, interval = COALESCE(?5, interval),
        cancel_at = ?6, canceled_at = ?7, created_at = COALESCE(?8, created_at), updated_at = ?9`)
    .bind(s.id, s.email, s.product_id, s.status, s.interval, s.cancel_at, s.canceled_at, s.created_at, new Date().toISOString()).run();
}

async function refreshSubscriptions(env) {
  if (!env.ZYLVIE_API_KEY) return;
  const { results } = await env.DB.prepare("SELECT id, email, status, cancel_at FROM subscriptions").all();
  const emails = [...new Set(results.filter(subscriptionCounts).map((r) => r.email))].slice(0, 500);
  const known = new Set(results.map((r) => r.id));
  for (const email of emails) {
    const res = await fetch(`${zylvieBase(env)}/subscriptions/verify?email=${encodeURIComponent(email)}`, {
      headers: { authorization: `Bearer ${env.ZYLVIE_API_KEY}`, accept: "application/json" },
    });
    if (!res.ok) { console.error("zylvie verify", res.status, email); continue; }
    const subs = await res.json().catch(() => null);
    if (!Array.isArray(subs)) continue;
    for (const z of subs) {
      if (!z || !z.subscription_id || !known.has(String(z.subscription_id))) continue; // only update subscriptions we already track
      await upsertSubscription(env, {
        id: String(z.subscription_id), email, product_id: null, status: String(z.status || "active"), interval: z.interval || null,
        cancel_at: z.cancel_at || null, canceled_at: z.canceled_at || null, created_at: z.created_at || null,
      });
    }
    await new Promise((r) => setTimeout(r, 600)); // stay well under Zylvie's 120 requests a minute
  }
}

// ---------- cancel from the account ----------
// The /cancel page and the bench's account menu cancel here, so Stripe and PayPal subscribers
// both cancel in one place, online, without writing in. Zylvie's cancel endpoint schedules a
// Stripe subscription to end at the close of the paid period, but ends a PayPal one at once;
// for PayPal we keep Pro (users.pro_until) until the end of the period already paid for.
// Needs ZYLVIE_API_KEY with "money writes" switched on in Zylvie > Settings > API.
const YEARLY_PRODUCT_IDS = ["P0Kdn1m2"]; // "Flavor Architect Pro (Yearly)" in Zylvie
function zylvieBase(env) { return (env.ZYLVIE_API_BASE || "https://api.zylvie.com").replace(/\/$/, ""); }
function gatewayOf(id) { return /^sub_/.test(id) ? "stripe" : /^I-/.test(id) ? "paypal" : "unknown"; }
function isYearly(row, env) {
  if (row.interval && /year|annual/i.test(String(row.interval))) return true;
  return YEARLY_PRODUCT_IDS.includes(row.product_id);
}
// End of the period already paid for: step from the start date in whole months or years.
function paidThrough(row, env, now = new Date()) {
  const start = row.created_at && !isNaN(Date.parse(row.created_at)) ? new Date(row.created_at) : now;
  const step = isYearly(row, env) ? 12 : 1;
  for (let k = step; k <= 1200; k += step) {
    const d = new Date(start); d.setUTCMonth(d.getUTCMonth() + k);
    if (d > now) return d;
  }
  return now;
}

async function subscriptionSummary(user, env) {
  const { results } = await env.DB.prepare("SELECT id, product_id, status, interval, cancel_at, created_at FROM subscriptions WHERE email = ? ORDER BY created_at DESC").bind(user.email).all();
  const subs = results.map((r) => ({
    plan: isYearly(r, env) ? "yearly" : "monthly",
    gateway: gatewayOf(r.id),
    active: subscriptionCounts(r),
    cancelScheduled: !!r.cancel_at && Date.parse(r.cancel_at) > Date.now(),
    endsAt: r.cancel_at || null,
    status: r.status,
  }));
  const proUntil = user.pro_until && Date.parse(user.pro_until) > Date.now() ? user.pro_until : null;
  return { email: user.email, pro: await isPro(user, env), proUntil, subscriptions: subs };
}

async function cancelSubscriptions(user, env) {
  if (!env.ZYLVIE_API_KEY) return json({ error: "Online cancelling isn't switched on yet. Use the other ways on the cancellation page." }, 503);
  const { results } = await env.DB.prepare("SELECT * FROM subscriptions WHERE email = ?").bind(user.email).all();
  const open = results.filter((r) => subscriptionCounts(r) && !r.cancel_at);
  if (!open.length) return json({ ok: true, cancelled: 0, ...(await subscriptionSummary(user, env)) });
  const failed = [];
  for (const row of open) {
    const res = await fetch(`${zylvieBase(env)}/subscriptions/cancel`, {
      method: "POST",
      headers: { authorization: `Bearer ${env.ZYLVIE_API_KEY}`, "content-type": "application/json", accept: "application/json", "x-zylvie-confirm": "money" },
      body: JSON.stringify({ subscription_id: row.id }),
    });
    const out = await res.json().catch(() => null);
    if (!res.ok || !out || out.status !== "success") {
      console.error("zylvie cancel failed", res.status, row.id, out && JSON.stringify(out).slice(0, 300));
      failed.push(row.id); continue;
    }
    const end = paidThrough(row, env).toISOString();
    const now = new Date().toISOString();
    // Mark it ending at the close of the paid period. Zylvie's webhook or the daily check may
    // later fill in its own date; for PayPal it will say "canceled", so Pro is kept by pro_until.
    await env.DB.prepare("UPDATE subscriptions SET cancel_at = ?, canceled_at = ?, updated_at = ? WHERE id = ?").bind(end, now, now, row.id).run();
    if (gatewayOf(row.id) !== "stripe") {
      const keep = user.pro_until && Date.parse(user.pro_until) > Date.parse(end) ? user.pro_until : end;
      await env.DB.prepare("UPDATE users SET pro_until = ?, pro_source = ? WHERE id = ?").bind(keep, "paid-through-after-cancel", user.id).run();
      user.pro_until = keep;
    }
  }
  if (failed.length === open.length) {
    return json({ error: "We couldn't reach the billing system to cancel. Try again in a minute, or use the cancel email on this page and we'll do it by hand." }, 502);
  }
  return json({ ok: true, cancelled: open.length - failed.length, partial: failed.length > 0, ...(await subscriptionSummary(user, env)) });
}

// ---------- cloud saves ----------
async function listBuilds(user, env) {
  const { results } = await env.DB.prepare("SELECT id, name, data, updated_at FROM builds WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?")
    .bind(user.id, MAX_BUILDS).all();
  return json({ builds: results.map((r) => ({ id: r.id, name: r.name, updatedAt: r.updated_at, data: safeParse(r.data) })) });
}

async function putBuild(request, user, env, id) {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return json({ error: "Bad build id." }, 400);
  const text = await request.text();
  if (text.length > MAX_BUILD_BYTES) return json({ error: "This build is too large to save." }, 413);
  const body = safeParse(text);
  if (!body || typeof body.data !== "object" || !body.data) return json({ error: "Nothing to save." }, 400);
  const name = String(body.name || body.data.n || "Untitled build").slice(0, 80);
  const now = new Date().toISOString();
  const existing = await env.DB.prepare("SELECT user_id FROM builds WHERE id = ?").bind(id).first();
  if (existing && existing.user_id !== user.id) return json({ error: "Bad build id." }, 400);
  if (!existing) {
    const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM builds WHERE user_id = ?").bind(user.id).first();
    if (n >= MAX_BUILDS) return json({ error: `You have ${MAX_BUILDS} saved builds. Delete some to save more.` }, 409);
  }
  await env.DB.prepare(`INSERT INTO builds (id, user_id, name, data, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
      ON CONFLICT(id) DO UPDATE SET name = ?3, data = ?4, updated_at = ?5 WHERE user_id = ?2`)
    .bind(id, user.id, name, JSON.stringify(body.data), now).run();
  return json({ ok: true, id, updatedAt: now });
}

// ---------- helpers ----------
function json(obj, status = 200, headers = {}) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
}
async function readJson(request) {
  const text = await request.text();
  return text.length > 4096 ? null : safeParse(text);
}
function list(v) { return String(v || "").split(",").map((s) => s.trim()).filter(Boolean); }
function safeParse(s) { try { return JSON.parse(s); } catch { return null; } }
function sameOrigin(request, url) {
  const origin = request.headers.get("origin");
  return !origin || origin === url.origin;
}
function normEmail(v) {
  const e = String(v || "").trim().toLowerCase();
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}
function randomCode() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(n).padStart(6, "0");
}
function randomToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
async function sha256(s) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function readCookie(request, name) {
  const h = request.headers.get("cookie") || "";
  for (const part of h.split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i) === name) return part.slice(i + 1);
  }
  return null;
}
function sessionCookie(value, maxAge, url) {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
