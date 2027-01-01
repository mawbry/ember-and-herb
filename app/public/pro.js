// Flavor Architect Pro gate.
//
// Every Pro check in the app goes through proStatus(), so billing can be wired in
// here later without touching the tools themselves.
//
// proStatus() asks /api/me (src/worker.js), which answers from the server's own record
// of who has Pro: an active Zylvie subscription for the account's email, users.pro_until
// or the PRO_EMAILS secret. Cloudflare preview links and localhost also unlock the
// browser-only tools ("Pro preview") so they can be tried.
//
// The batch scaler and recipe card run in the browser, so this check can be got
// around by someone determined. Cloud saves are checked again on the server.

export const FREE_SAVE_LIMIT = 10;
export const PRO_PRICE = "$3 a month or $20 a year";
// Zylvie cart links on our own checkout domain (checkout.flavorarchitect.com is a CNAME to
// domains.zylvie.com, set as the Flavor Architect brand's custom domain in Zylvie > White
// Label). They skip Zylvie's product pages; the product page is /pro/. After paying, Zylvie
// sends buyers to /bench/?welcome=pro.
export const PRO_CHECKOUT = {
  monthly: "https://checkout.flavorarchitect.com/cart/add/6maBDR8W",
  yearly: "https://checkout.flavorarchitect.com/cart/add/P0Kdn1m2",
};

const API_READY = true;
const PRODUCTION_HOSTS = new Set([
  "ember-and-herb-bench.cindermint.workers.dev",
  "flavorarchitect.com",
  "www.flavorarchitect.com",
]);

function isPreviewHost(host) {
  if (host === "localhost" || host === "127.0.0.1") return true;
  // Cloudflare preview URLs look like <version-or-alias>-ember-and-herb-bench.cindermint.workers.dev
  return !PRODUCTION_HOSTS.has(host) && host.endsWith("-ember-and-herb-bench.cindermint.workers.dev");
}

let cached = null;

// Resolves to {
//   pro:      the browser-only Pro tools (scaler, card) are unlocked,
//   cloud:    the server says this account has Pro, so cloud saves work,
//   signedIn, email,
//   source:   "account" | "preview" | "none",
// }.
export function proStatus({ refresh = false } = {}) {
  if (cached && !refresh) return cached;
  cached = (async () => {
    let me = null;
    if (API_READY) {
      try {
        const res = await fetch("/api/me", { credentials: "same-origin", headers: { accept: "application/json" } });
        if (res.ok && (res.headers.get("content-type") || "").includes("application/json")) me = await res.json();
      } catch {}
    }
    const base = { signedIn: !!(me && me.signedIn), email: (me && me.email) || null, cloud: !!(me && me.pro === true) };
    if (base.cloud) return { ...base, pro: true, source: "account" };
    if (isPreviewHost(location.hostname)) return { ...base, pro: true, source: "preview" };
    return { ...base, pro: false, source: "none" };
  })();
  return cached;
}

async function post(path, body) {
  const res = await fetch(path, { method: "POST", credentials: "same-origin",
    headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body || {}) });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new Error((data && data.error) || "Something went wrong. Try again.");
  return data;
}
export const startSignIn = (email) => post("/api/auth/start", { email });
export const verifySignIn = (email, code) => post("/api/auth/verify", { email, code });
export const signOut = () => post("/api/auth/logout");

// ---------- cloud saves (Pro, checked on the server) ----------
async function call(method, path, body) {
  const res = await fetch(path, { method, credentials: "same-origin",
    headers: { "content-type": "application/json", accept: "application/json" }, body: body ? JSON.stringify(body) : undefined });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) throw new Error((data && data.error) || "Something went wrong. Try again.");
  return data;
}
export const listCloudBuilds = () => call("GET", "/api/builds").then((d) => d.builds || []);
export const putCloudBuild = (id, name, data) => call("PUT", `/api/builds/${encodeURIComponent(id)}`, { name, data });
export const deleteCloudBuild = (id) => call("DELETE", `/api/builds/${encodeURIComponent(id)}`);
export function newBuildId() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// ---------- subscription (cancel page) ----------
export const getSubscription = () => call("GET", "/api/subscription");
export const cancelSubscription = () => call("POST", "/api/subscription", { action: "cancel" });
