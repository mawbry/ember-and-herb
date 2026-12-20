// Flavor Architect account Worker.
//
// Serves /api/* (sign-in by emailed code, who am I, cloud saves). Everything else is
// the static site in ./public, served by Cloudflare's asset handling.
//
// Bindings (wrangler.jsonc):
//   DB     D1 database "flavor-architect"
//   EMAIL  Cloudflare Email Service, sending from flavorarchitect.com
//   ASSETS the static site
// Optional secret:
//   PRO_EMAILS  comma-separated emails that get Pro without billing (owner and testers)
// Preview builds use their own database and set PREVIEW_ALL_PRO, so every signed-in
// account is Pro there for testing.
//
// Pro is decided here, on the server, from users.pro_until (billing will set it once
// Zylvie is wired in) or PRO_EMAILS. Cloud saves refuse anyone who isn't Pro.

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
];
let schemaReady = null;
function ensureSchema(env) {
  if (!schemaReady) schemaReady = env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s))).catch((e) => { schemaReady = null; throw e; });
  return schemaReady;
}

export default {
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
    return json({ signedIn: true, email: user.email, pro: isPro(user, env) });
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
    if (!isPro(user, env)) return json({ error: "Cloud saves are part of Pro." }, 403);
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
  return json({ signedIn: true, email: user.email, pro: isPro(user, env) }, 200, { "set-cookie": sessionCookie(token, maxAge, url) });
}

async function currentUser(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  return env.DB.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`)
    .bind(await sha256(token), Date.now()).first();
}

function isPro(user, env) {
  if (env.PREVIEW_ALL_PRO === "1") return true; // preview builds only (separate database)
  if (user.pro_until && Date.parse(user.pro_until) > Date.now()) return true;
  const grants = String(env.PRO_EMAILS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return grants.includes(user.email);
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
