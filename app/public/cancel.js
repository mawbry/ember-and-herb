// Cancel Pro page: sign in with an emailed code if needed, then cancel through the account.
// The server cancels each live Zylvie subscription (Stripe or PayPal) for the account's email.
import { startSignIn, verifySignIn, signOut, getSubscription, cancelSubscription } from "/pro.js";

const box = document.getElementById("cancel-state");
const fmt = (iso) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });

function h(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const k of kids) if (k) n.append(k);
  return n;
}
function show(...kids) { box.replaceChildren(...kids.filter(Boolean)); }
function errorLine(msg) { return h("p", { class: "warn-line", role: "alert", text: msg }); }

async function load() {
  let sub;
  try { sub = await getSubscription(); }
  catch (e) { return /sign in/i.test(e.message) ? showSignIn() : show(errorLine(e.message)); }
  showAccount(sub);
}

function showSignIn(note) {
  let email = "";
  const emailForm = h("form", {},
    h("label", { for: "c-email", class: "label", text: "Email you used at checkout" }),
    h("input", { id: "c-email", type: "email", autocomplete: "email", required: "", maxlength: "254" }),
    h("button", { type: "submit", class: "btn btn-ember", text: "Email me a code" }));
  const err = h("p", { class: "warn-line", role: "alert", hidden: "" });
  const fail = (m) => { err.textContent = m; err.hidden = false; };
  emailForm.addEventListener("submit", async (e) => {
    e.preventDefault(); err.hidden = true;
    email = emailForm.querySelector("input").value.trim();
    const btn = emailForm.querySelector("button"); btn.disabled = true;
    try { await startSignIn(email); showCode(); } catch (x) { fail(x.message); } finally { btn.disabled = false; }
  });
  function showCode() {
    const codeForm = h("form", {},
      h("label", { for: "c-code", class: "label", text: "Code" }),
      h("input", { id: "c-code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "7", required: "" }),
      h("button", { type: "submit", class: "btn btn-ember", text: "Sign in" }));
    codeForm.addEventListener("submit", async (e) => {
      e.preventDefault(); err.hidden = true;
      const btn = codeForm.querySelector("button"); btn.disabled = true;
      try { await verifySignIn(email, codeForm.querySelector("input").value.replace(/\s/g, "")); await load(); }
      catch (x) { fail(x.message); btn.disabled = false; }
    });
    show(h("p", { text: `We sent a 6-digit code to ${email}. It works for 15 minutes. Check spam if it isn't there in a minute.` }), codeForm, err);
    codeForm.querySelector("input").focus();
  }
  show(note ? h("p", { text: note }) : null,
    h("p", { text: "Sign in with the email address you used at checkout. We'll email you a code, then show your subscription and a button to cancel it." }),
    emailForm, err);
}

function showAccount(sub, justCancelled) {
  const live = (sub.subscriptions || []).filter((s) => s.active);
  const open = live.filter((s) => !s.cancelScheduled);
  const ending = live.filter((s) => s.cancelScheduled);
  const who = h("p", { class: "sub-line" }, `Signed in as ${sub.email}. `,
    h("button", { type: "button", class: "link-btn", text: "Not you?", onclick: async () => { try { await signOut(); } catch {} showSignIn(); } }));

  const lines = [];
  if (justCancelled) lines.push(h("p", { class: "ok", text: "Done. Your Pro subscription is cancelled, and you won't be charged again." }));
  for (const s of open) {
    lines.push(h("p", { class: "sub-line", text: `Pro ${s.plan}, paid by ${s.gateway === "paypal" ? "PayPal" : "card"}. Renews automatically until you cancel.` }));
  }
  for (const s of ending) {
    lines.push(h("p", { class: "sub-line", text: `Pro ${s.plan}: cancelled. Pro stays on until ${fmt(s.endsAt)}, and you won't be charged again.` }));
  }
  if (!live.length && sub.proUntil) lines.push(h("p", { class: "sub-line", text: `Your subscription is cancelled. Pro stays on until ${fmt(sub.proUntil)}, and you won't be charged again.` }));
  if (!live.length && !sub.proUntil) lines.push(h("p", { class: "sub-line", text: "There's no active Pro subscription for this email address, so there's nothing to cancel. If you paid with a different email address, sign in with that one." }));

  let action = null;
  if (open.length) {
    const err = h("p", { class: "warn-line", role: "alert", hidden: "" });
    const btn = h("button", { type: "button", class: "btn btn-ember btn-lg", text: "Cancel my Pro subscription" });
    btn.addEventListener("click", async () => {
      btn.disabled = true; err.hidden = true;
      try { showAccount(await cancelSubscription(), true); }
      catch (x) { err.textContent = x.message; err.hidden = false; btn.disabled = false; }
    });
    action = h("div", {}, h("form", { onsubmit: (e) => e.preventDefault() }, btn), err);
  }
  show(who, ...lines, action);
}

load();
