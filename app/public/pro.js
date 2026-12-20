// Flavor Architect Pro gate.
//
// Every Pro check in the app goes through proStatus(), so billing can be wired in
// here later without touching the tools themselves.
//
// Today there is no billing (Zylvie isn't set up yet) and no account server, so:
//   - the live site answers "not Pro";
//   - Cloudflare preview links and localhost answer "Pro preview", so the tools can
//     be tried before launch.
// When the account Worker exists, set API_READY to true. proStatus() will then ask
// /api/me, which answers from the server's own record of who has paid.
//
// The batch scaler and recipe card run in the browser, so this check can be got
// around by someone determined. Cloud saves will be checked on the server.

export const FREE_SAVE_LIMIT = 10;
export const PRO_PRICE = "$3 a month or $20 a year";

const API_READY = false;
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

// Resolves to { pro: boolean, source: "account" | "preview" | "none" }.
export function proStatus() {
  if (cached) return cached;
  cached = (async () => {
    if (API_READY) {
      try {
        const res = await fetch("/api/me", { credentials: "same-origin", headers: { accept: "application/json" } });
        if (res.ok && (res.headers.get("content-type") || "").includes("application/json")) {
          const me = await res.json();
          if (me && me.pro === true) return { pro: true, source: "account" };
        }
      } catch {}
    }
    if (isPreviewHost(location.hostname)) return { pro: true, source: "preview" };
    return { pro: false, source: "none" };
  })();
  return cached;
}
