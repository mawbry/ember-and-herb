// Flavor Architect flavor bench.
// Reads /data/bench.json (built from the merged dataset by app/scripts/build_bench_data.py)
// and computes everything in the browser. Nothing is sent anywhere.

import { proStatus, FREE_SAVE_LIMIT, PRO_PRICE, startSignIn, verifySignIn, signOut,
  listCloudBuilds, putCloudBuild, deleteCloudBuild, newBuildId } from "/pro.js";

const FORMATS = [
  { id: "sauce", label: "Sauce",
    placeholder: "Try tomato, garlic, cumin, lime juice…",
    hint: "Any sauce, with or without heat: salsas, dressings, marinades, glazes, curry and pan sauces. Mix spices, herbs, aromatics and the library's bases. Heat is optional; add a chile only if you want one." },
  { id: "hot-sauce", label: "Hot sauce",
    placeholder: "Try habanero, garlic, cider vinegar…",
    hint: "Start with your peppers, then add your base: vinegars, citrus juice, oils, tomato and tomatillo, fruit, vegetables, chocolate, coconut milk, fermented pastes, sweeteners, water and savory sauces are in the library. Add anything else as another ingredient so the heat estimate accounts for it." },
  { id: "rub", label: "Rub",
    hint: "A dry mix for the outside of meat, fish or vegetables. Peppers and spices from the library chart directly." },
  { id: "paste", label: "Paste",
    hint: "A wet, ground mix of chiles, aromatics and spices. Add oil, citrus or other liquids as other ingredients." },
  { id: "blend", label: "Blend",
    hint: "A dry seasoning blend. You can start from one of the classic blends below." },
  { id: "finishing-oil", label: "Finishing oil",
    hint: "Add the oil as another ingredient. The bench reads the mix as if everything were blended in; it doesn't model how much heat or flavor moves from solids into oil." },
];

const KIND_LABEL = {
  capsicum: "Chile pepper", herb: "Herb", spice: "Spice", seed: "Seed", salt: "Salt",
  peppercorn: "Peppercorn", root: "Root", allium: "Allium", fruit: "Fruit", flower: "Flower", other: "Other",
  acid: "Base · acid", oil: "Base · oil", paste: "Base · paste", sauce: "Base · sauce", sweetener: "Base · sweetener",
  liquid: "Base · liquid", vegetable: "Vegetable",
};
// Sequential ember ramp, light to dark, one step per heat band.
const BAND_COLORS = ["#F1E4D0", "#F6C27A", "#EFA04F", "#D9662B", "#B2441B", "#7E2A12"];
const BAND_TOP = 3_200_000; // upper end of the meter's last band (hottest spine pepper is ~3,000,000)

let DATA, BY_ID, DIRS, BANDS;
let AMAZON = {}; // ingredient id -> { url }, from /data/amazon-links.json
let PRO = { pro: false, cloud: false, signedIn: false, email: null, source: "none" }; // set in boot() from pro.js
let CLOUD = null; // the account's cloud builds when PRO.cloud, else null
let state = blankState();
let tableMode = false;

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") n.className = v;
    else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? "" : v);
  }
  for (const c of kids.flat()) if (c != null) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
};

function blankState() {
  return { format: "sauce", name: "Untitled build", items: [], startedFrom: null, notes: "", batch: null };
}
// replaceChildren that skips null/false, like el() does.
const fill = (node, ...kids) => node.replaceChildren(...kids.flat().filter((k) => k != null && k !== false));
let keySeq = 1;
const newKey = () => `k${keySeq++}`;

// ---------- formatting ----------
function sig2(n) {
  if (n === 0) return 0;
  const p = Math.pow(10, Math.floor(Math.log10(Math.abs(n))) - 1);
  return Math.round(n / p) * p;
}
const fmtInt = (n) => Math.round(n).toLocaleString("en-US");
const fmtPct = (x) => `${Math.round(x * 100)}%`;
function fmtShu(min, max) {
  return min === max ? fmtInt(min) : `${fmtInt(min)}–${fmtInt(max)}`;
}
function bandFor(shu) {
  let b = BANDS[0];
  for (const x of BANDS) if (shu >= x.min) b = x;
  return b;
}
const bandIndex = (shu) => BANDS.indexOf(bandFor(shu));
function norm(s) {
  return s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 ]/g, " ");
}

// ---------- computation ----------
function itemInfo(it) {
  return it.id ? BY_ID.get(it.id) : null;
}
function compute() {
  const live = state.items.filter((it) => it.parts > 0);
  const total = live.reduce((a, it) => a + it.parts, 0);
  const share = new Map(live.map((it) => [it.key, total ? it.parts / total : 0]));

  // Heat: each pepper's SHU range diluted by its share of the parts.
  let hmin = 0, hmax = 0;
  const left = [], parentUsed = [], bite = [];
  let hasCustom = false, peppers = 0;
  for (const it of live) {
    const ing = itemInfo(it);
    const s = share.get(it.key);
    if (!ing) { hasCustom = true; continue; }
    if (ing.shu) {
      hmin += s * ing.shu[0]; hmax += s * ing.shu[1]; peppers++;
      if (ing.heat === "parent_headline") parentUsed.push(ing);
    } else if (ing.kind === "capsicum") {
      left.push(ing);
    } else if (ing.words && ing.words.Pungent) {
      bite.push(ing);
    }
  }

  // Flavor, two separate layers.
  const words = Object.fromEntries(DIRS.map((d) => [d, { v: 0, from: [] }]));
  const scores = Object.fromEntries(DIRS.map((d) => [d, { v: 0, from: [] }]));
  let covWords = 0, covScores = 0, covNeutral = 0, covNone = 0;
  const noData = [], neutral = [];
  for (const it of live) {
    const ing = itemInfo(it);
    const s = share.get(it.key);
    if (ing && ing.words) covWords += s;
    else if (ing && ing.scores) covScores += s;
    else if (ing && (ing.neutral || ing.heatOnly)) { covNeutral += s; neutral.push(ing.name); }
    else { covNone += s; noData.push(ing ? ing.name : it.name); }
    if (!ing) continue;
    for (const d of DIRS) {
      if (ing.words && ing.words[d]) {
        words[d].v += s;
        words[d].from.push({ name: ing.name, share: s, words: (ing.wordsByDir || {})[d] || [] });
      }
      if (ing.scores && ing.scores[d]) {
        scores[d].v += s * ing.scores[d];
        scores[d].from.push({ name: ing.name, share: s, score: ing.scores[d], src: ing.scoreSource });
      }
    }
  }
  return { live, total, share, heat: { min: hmin, max: hmax, left, parentUsed, bite, hasCustom, peppers },
    words, scores, cov: { words: covWords, scores: covScores, neutral: covNeutral, none: covNone, noData, neutralNames: neutral } };
}

// ---------- rendering: formats ----------
function renderFormats() {
  const nav = $("#formats");
  fill(nav, ...FORMATS.map((f) => el("button", {
    role: "tab", type: "button", "aria-selected": String(state.format === f.id), text: f.label,
    onclick: () => { state.format = f.id; persistDraft(); renderAll(); },
  })));
  const f = FORMATS.find((x) => x.id === state.format);
  $("#format-hint").textContent = f.hint;
  $("#search").placeholder = f.placeholder || "Try habanero, cumin, smoked paprika…";
}

// ---------- rendering: rows ----------
function heatChip(ing) {
  if (!ing) return el("span", { class: "chip", text: "no library data" });
  if (ing.shu) {
    const i = bandIndex(ing.shu[1]);
    return el("span", { class: "chip", title: ing.heat === "parent_headline" ? "Uses the parent pepper's PepperScale range" : "PepperScale range" },
      el("span", { class: "dot", style: `background:${BAND_COLORS[i]}` }), `${fmtShu(...ing.shu)} SHU`);
  }
  if (ing.heat === "sources_differ") return el("span", { class: "chip warn", text: "heat: sources differ" });
  if (ing.heat === "no_sourced_figure") return el("span", { class: "chip warn", text: "heat: no sourced figure" });
  return null;
}
function renderRows(c) {
  const ol = $("#rows");
  fill(ol, ...state.items.map((it) => {
    const ing = itemInfo(it);
    const name = ing && ing.url
      ? el("a", { href: ing.url, target: "_blank", rel: "noopener", text: ing.name, title: `Open on ${ing.site === "pepperscale" ? "PepperScale" : "SPICEography"}` })
      : el("span", { class: "nm", text: ing ? ing.name : it.name });
    const meta = el("div", { class: "row-meta" },
      el("span", { text: ing ? KIND_LABEL[ing.kind] || ing.kind : "Other ingredient" }),
      heatChip(ing),
      ing && ing.empty ? el("span", { text: ing.empty }) : null,
      ing && ing.neutral ? el("span", { text: "Neutral: dilutes the mix, adds no flavor direction" }) : null,
      ing && ing.heatOnly ? el("span", { title: `"${ing.heatOnly.quote}"` }, "Heat only: ",
        ing.heatOnly.url ? el("a", { href: ing.heatOnly.url, target: "_blank", rel: "noopener", text: ing.heatOnly.publisher || "source" }) : "its source",
        " calls its flavor neutral") : null,
      ing && ing.credit && ing.credit.length ? el("span", {}, "Notes from ",
        ing.credit.flatMap((c, i) => [i ? ", " : "", el("a", { href: c.url, target: "_blank", rel: "noopener", text: c.publisher })])) : null,
      it.note ? el("span", { class: "warn", text: `source: "${it.note}"` }) : null,
      it.id && AMAZON[it.id] ? el("a", { class: "buy", href: AMAZON[it.id].url, target: "_blank", rel: "sponsored nofollow noopener",
        text: "Find on Amazon", title: "Paid link: opens an Amazon search" }) : null,
    );
    const input = el("input", {
      type: "number", min: "0", step: "any", inputmode: "decimal", value: it.parts ?? "",
      "aria-label": `Parts of ${ing ? ing.name : it.name}`, class: it.parts == null ? "needs" : null,
      placeholder: "set",
      oninput: (e) => {
        const v = parseFloat(e.target.value);
        it.parts = Number.isFinite(v) && v >= 0 ? v : null;
        e.target.classList.toggle("needs", it.parts == null);
        persistDraft(); renderReadout(); refreshShares();
      },
    });
    const sh = c.share.get(it.key);
    return el("li", { class: "row", "data-key": it.key },
      el("div", { class: "row-name" }, name, meta),
      input,
      el("span", { class: "share", text: sh ? fmtPct(sh) : "–" }),
      el("button", { class: "rm", type: "button", "aria-label": `Remove ${ing ? ing.name : it.name}`, text: "×",
        onclick: () => { state.items = state.items.filter((x) => x !== it); persistDraft(); renderAll(); } }),
    );
  }));
  $("#rows-empty").hidden = state.items.length > 0;
  $("#aff-note").hidden = !state.items.some((it) => it.id && AMAZON[it.id]);
  $(".rows-head").style.visibility = state.items.length ? "visible" : "hidden";
}

function refreshShares() {
  const c = compute();
  for (const li of document.querySelectorAll("#rows .row[data-key]")) {
    const sh = c.share.get(li.dataset.key);
    li.querySelector(".share").textContent = sh ? fmtPct(sh) : "–";
  }
}

// ---------- rendering: heat ----------
function meterPos(shu) {
  // Each band gets an equal slice; position inside a band is logarithmic.
  if (shu <= 0) return 0;
  const i = bandIndex(shu);
  const lo = Math.max(BANDS[i].min, 1);
  const hi = i + 1 < BANDS.length ? BANDS[i + 1].min : BAND_TOP;
  const t = Math.min(1, Math.max(0, Math.log(shu / lo) / Math.log(hi / lo)));
  return (i + t) / BANDS.length;
}
function renderHeat(c) {
  const card = $("#heat-card");
  const h = c.heat;
  const notes = [];
  // Heat is optional. With no chile on the bench, show a quiet line instead of an empty meter
  // (except an empty Hot sauce bench, where the meter shows what the build is for).
  const noHeatItems = !h.peppers && !h.left.length;
  const quiet = noHeatItems && (c.live.length > 0 || state.format !== "hot-sauce");
  card.classList.toggle("heat-quiet", quiet);
  if (quiet) {
    if (h.hasCustom) notes.push(el("li", { text: "Other ingredients count as no heat. If one carries heat (a hot sauce, chile flakes), add the chile from the library instead so it's counted." }));
    if (h.bite.length) notes.push(el("li", { text: `${h.bite.map((x) => x.name).join(", ")} ${h.bite.length > 1 ? "bring" : "brings"} bite that isn't capsaicin heat. It shows under Pungent.` }));
    card.style.setProperty("--glow", "rgba(0,0,0,0)");
    fill(card,
      el("div", { class: "heat-top" },
        el("div", { class: "heat-label" }, "Heat ", el("span", { class: "opt", text: "optional" })),
      ),
      el("p", { class: "heat-quiet-text", text: c.live.length
        ? "No chile in this build, so there's no heat to read. Add a pepper any time and the heat estimate shows here."
        : "Add a pepper if you want heat; the estimate shows here. A build doesn't need one." }),
      notes.length ? el("ul", { class: "heat-notes" }, notes) : null,
    );
    return;
  }
  let big, bandText;
  if (!c.live.length) {
    big = el("div", { class: "heat-num", text: "—" });
    bandText = "Add ingredients to read heat";
  } else if (h.max === 0) {
    big = el("div", { class: "heat-num" }, "0 ", el("small", { text: "SHU" }));
    bandText = h.left.length ? "No counted heat" : "No heat from peppers";
  } else {
    const lo = sig2(h.min), hi = sig2(h.max);
    big = el("div", { class: "heat-num" }, `≈ ${fmtShu(lo, hi)} `, el("small", { text: "SHU" }));
    const b1 = bandFor(h.min).label, b2 = bandFor(h.max).label;
    bandText = b1 === b2 ? b1 : `${b1} to ${b2}`;
  }
  if (c.live.length && h.peppers) {
    notes.push(el("li", { text: "Rough estimate: each pepper's PepperScale range, diluted by its share of the parts. It assumes parts by weight. PepperScale's ranges are per pepper type and don't record a fresh or dried basis, so real heat depends on the pods and the prep. Only a lab test measures it." }));
  }
  for (const ing of h.left) {
    const figs = (ing.heatClaims || []).map((x) => x.text).join(" or ");
    notes.push(el("li", { class: "warn", text: ing.heat === "sources_differ"
      ? `${ing.name} isn't counted: sources differ${figs ? ` (${figs} SHU)` : ""} and PepperScale has no range for it yet.`
      : `${ing.name} isn't counted: there's no sourced SHU figure for it yet.` }));
  }
  for (const ing of h.parentUsed) {
    const parent = BY_ID.get(ing.parent);
    notes.push(el("li", { text: `${ing.name} uses ${parent.name}'s PepperScale range.${ing.heatClaims && ing.heatClaims.length ? ` Other published figures for the powder: ${ing.heatClaims.map((x) => x.text).join("; ")} SHU.` : ""}` }));
  }
  if (h.hasCustom) notes.push(el("li", { text: "Other ingredients count as no heat. If one carries heat (a hot sauce, chile flakes), the estimate runs low." }));
  if (h.bite.length) notes.push(el("li", { text: `${h.bite.map((x) => x.name).join(", ")} ${h.bite.length > 1 ? "bring" : "brings"} bite that isn't capsaicin heat. It shows under Pungent, not here.` }));

  const meter = el("div", { class: "meter", "aria-hidden": "true" },
    el("div", { class: "meter-track" }, BANDS.map((b, i) => el("span", { style: `background:${BAND_COLORS[i]}` }))),
  );
  if (c.live.length && h.max > 0) {
    const a = meterPos(h.min), z = meterPos(h.max);
    meter.append(el("div", { class: "meter-range", style: `left:calc(${a * 100}% - 3px);width:calc(${(z - a) * 100}% + 6px)` }));
  }
  const glowIdx = h.max > 0 ? bandIndex(h.max) : -1;
  card.style.setProperty("--glow", glowIdx >= 0 ? `${BAND_COLORS[glowIdx]}66` : "rgba(0,0,0,0)");
  fill(card, 
    el("div", { class: "heat-top" },
      el("div", {}, el("div", { class: "heat-label", text: "Heat" }), big),
      el("div", { class: "heat-band", text: bandText }),
    ),
    meter,
    el("div", { class: "meter-labels", "aria-hidden": "true" }, BANDS.map((b) => el("span", { text: b.label }))),
    notes.length ? el("ul", { class: "heat-notes" }, notes) : null,
  );
}

// ---------- rendering: flavor ----------
const tooltip = () => $("#tooltip");
function showTip(e, node) {
  const t = tooltip();
  fill(t, node);
  t.hidden = false;
  const r = (e.currentTarget || e.target).getBoundingClientRect();
  const tw = t.offsetWidth, th = t.offsetHeight;
  let x = r.left + r.width / 2 - tw / 2, y = r.top - th - 8;
  if (y < 8) y = r.bottom + 8;
  x = Math.max(8, Math.min(window.innerWidth - tw - 8, x));
  t.style.left = `${x}px`; t.style.top = `${y}px`;
}
const hideTip = () => { tooltip().hidden = true; };

function tipFor(series, d, cell) {
  const head = series === "words"
    ? el("div", {}, el("strong", { text: d }), ` · ${fmtPct(cell.v)} of the mix has a sourced ${d.toLowerCase()} note`)
    : el("div", {}, el("strong", { text: d }), ` · ${cell.v.toFixed(1)} / 10`);
  if (!cell.from.length) return el("div", {}, head, el("div", { class: "t-sub", text: "Nothing in the mix points here." }));
  const list = el("ul", {}, cell.from.sort((a, b) => b.share - a.share).slice(0, 6).map((f) => el("li", {},
    `${f.name} (${fmtPct(f.share)})`,
    series === "words"
      ? (f.words.length ? el("span", { class: "t-sub", text: `: ${f.words.join(", ")}` }) : null)
      : el("span", { class: "t-sub", text: `: ${f.score}/10, ${f.src === "hand_set" ? "hand-set" : "formula, locked Nov 2026"}` }),
  )));
  return el("div", {}, head, list);
}
function renderBars(series, data, max) {
  const wrap = document.querySelector(`.bars[data-series=${series}]`);
  fill(wrap, ...DIRS.map((d) => {
    const cell = data[d];
    const w = Math.min(1, cell.v / max);
    const label = series === "words" ? fmtPct(cell.v) : cell.v.toFixed(1);
    const row = el("div", {
      class: `bar-row${cell.v ? "" : " zero"}`, tabindex: "0",
      "aria-label": series === "words" ? `${d}: ${label} of the mix has a sourced note` : `${d}: ${label} out of 10`,
      onmouseenter: (e) => showTip(e, tipFor(series, d, cell)), onmouseleave: hideTip,
      onfocus: (e) => showTip(e, tipFor(series, d, cell)), onblur: hideTip,
    },
      el("span", { class: "dir", text: d }),
      el("span", { class: "track" },
        el("span", { class: "fill", style: `width:${w * 100}%` }),
        cell.v ? el("span", { class: "val", style: `left:${w * 100}%`, text: label }) : null,
      ),
    );
    return row;
  }));
}
function renderCoverage(c) {
  const p = $("#coverage");
  if (!c.live.length) { p.textContent = "Add ingredients with parts to see the flavor readout."; return; }
  const parts = [];
  if (c.cov.words) parts.push(`${fmtPct(c.cov.words)} has sourced notes`);
  if (c.cov.scores) parts.push(`${fmtPct(c.cov.scores)} has pepper scores`);
  if (c.cov.neutral) parts.push(`${fmtPct(c.cov.neutral)} is neutral in flavor and adds no flavor direction (${c.cov.neutralNames.join(", ")})`);
  if (c.cov.none) parts.push(`${fmtPct(c.cov.none)} has no flavor data yet (${c.cov.noData.join(", ")})`);
  fill(p, 
    el("span", { text: `Of this mix, ${parts.join("; ")}.` }),
    el("span", { class: "bar", "aria-hidden": "true" },
      c.cov.words ? el("span", { style: `width:${c.cov.words * 100}%;background:var(--herb)` }) : null,
      c.cov.scores ? el("span", { style: `width:${c.cov.scores * 100}%;background:var(--ember)` }) : null,
      c.cov.neutral ? el("span", { style: `width:${c.cov.neutral * 100}%;background:var(--herb-soft)` }) : null,
      c.cov.none ? el("span", { style: `width:${c.cov.none * 100}%;background:var(--line)` }) : null,
    ),
  );
}
function renderTable(c) {
  const tv = $("#table-view");
  fill(tv, el("table", {},
    el("thead", {}, el("tr", {}, el("th", { text: "Direction" }), el("th", { text: "Sourced notes (share of mix)" }), el("th", { text: "Pepper score (0–10)" }), el("th", { text: "From" }))),
    el("tbody", {}, DIRS.map((d) => {
      const names = [...new Set([...c.words[d].from, ...c.scores[d].from].map((f) => f.name))];
      return el("tr", {},
        el("td", { text: d }),
        el("td", { class: "num", text: fmtPct(c.words[d].v) }),
        el("td", { class: "num", text: c.scores[d].v.toFixed(1) }),
        el("td", { text: names.join(", ") || "–" }));
    })),
  ));
}

// ---------- pairing read ----------
// Top-level on purpose: one plain line per pair saying why they go together.
// The Capsaicin Code is an optional "go deeper" link; nothing here needs the book.
const BOOKS = {
  code: { title: "The Capsaicin Code", url: "https://shop.pepperscale.com/p/the-capsaicin-code" },
  sauces: { title: "50 Spicy Sauces & Salsas", url: "https://shop.pepperscale.com/p/spicy-salsas-and-sauces" },
  jalapeno: { title: "50 Easy Jalape\u00f1o Recipes", url: "https://shop.pepperscale.com/p/easy-jalapeno-recipes" },
  global: { title: "100 Spicy Recipes from Around the World", url: "https://shop.pepperscale.com/p/100-spicy-recipes-from-around-the-world" },
};
const BOOK_URL = BOOKS.code.url;
const PAIRING_URL = "https://pepperscale.com/chili-pepper-flavor-pairing/";
const SHOW_ROWS = 6;
const ACID_CATS = new Set(["Citrus & Acid"]);
const FAT_CATS = new Set(["Dairy & Fat"]);

// Which classic blends put two ingredients together: "a|b" -> blend names.
let BLEND_PAIRS = null;
function blendPairs() {
  if (BLEND_PAIRS) return BLEND_PAIRS;
  BLEND_PAIRS = new Map();
  for (const b of DATA.blends) {
    // Only ingredients in the same version count as used together.
    for (const v of b.versions) {
      const ids = new Set();
      for (const c of v.components) {
        const g = c.id && BY_ID.get(c.id);
        if (!g || g.kind === "salt" || g.neutral) continue;
        ids.add(c.id);
        if (g.parent) ids.add(g.parent);
      }
      const list = [...ids];
      for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
        const k = [list[i], list[j]].sort().join("|");
        if (!BLEND_PAIRS.has(k)) BLEND_PAIRS.set(k, []);
        const names = BLEND_PAIRS.get(k);
        if (!names.includes(b.name)) names.push(b.name);
      }
    }
  }
  return BLEND_PAIRS;
}
// Which PepperScale recipes use two ingredients together: "a|b" -> recipes.
let RECIPE_PAIRS = null;
function recipePairs() {
  if (RECIPE_PAIRS) return RECIPE_PAIRS;
  RECIPE_PAIRS = new Map();
  for (const r of DATA.recipes || []) {
    const ids = new Set();
    for (const id of r.i) { const g = BY_ID.get(id); if (!g) continue; ids.add(id); if (g.parent) ids.add(g.parent); }
    const list = [...ids];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const k = [list[i], list[j]].sort().join("|");
      if (!RECIPE_PAIRS.has(k)) RECIPE_PAIRS.set(k, []);
      const rs = RECIPE_PAIRS.get(k);
      if (!rs.includes(r)) rs.push(r);
    }
  }
  // Lead with the simplest recipe: a short list is usually a sauce or paste, not a full dish.
  for (const rs of RECIPE_PAIRS.values()) rs.sort((x, y) => x.i.length - y.i.length);
  return RECIPE_PAIRS;
}
// Salt and neutral bases go with everything, so they never make a match.
function pairable(it) { const g = itemInfo(it); return g && g.kind !== "salt" && !g.neutral; }

function nameKey(s) {
  let k = s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).join(" ");
  if (k.endsWith("s") && !k.endsWith("ss")) k = k.slice(0, -1);
  return k;
}
function labelOf(it) { const ing = itemInfo(it); return ing ? ing.name : it.name; }
// The ids an item answers to: its own, and its parent pepper's for a powder.
function idsOf(it) {
  const ing = itemInfo(it);
  if (!ing) return [];
  return ing.parent ? [ing.id, ing.parent] : [ing.id];
}

function computePairing(c) {
  const items = c.live;
  const links = [];
  const linked = new Set();
  const seen = new Set();
  const add = (a, b, link) => {
    const sig = [a.key, b.key].sort().join("|") + "|" + link.type + "|" + link.kind + "|" + (link.partner || link.compounds || "");
    if (seen.has(sig)) return;
    seen.add(sig);
    links.push({ a, b, ...link });
    linked.add(a.key); linked.add(b.key);
  };
  const samePepper = (a, b) => idsOf(a).some((x) => idsOf(b).includes(x));

  // 1. PepperScale's pepper pairings.
  for (const a of items) {
    for (const pid of idsOf(a)) {
      for (const p of DATA.pairings[pid] || []) {
        for (const b of items) {
          if (b === a || samePepper(a, b)) continue;
          const hit = itemInfo(b)
            ? (p.ids || []).some((x) => idsOf(b).includes(x))
            : nameKey(b.name) === p.k;
          if (hit) add(a, b, { kind: "pepperscale", type: p.t, partner: p.p, near: !!p.near && !!itemInfo(b), hook: p.h, source: p.s });
        }
      }
    }
  }
  // 2. Shared key aroma compounds.
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const A = itemInfo(items[i]), B = itemInfo(items[j]);
      if (!A || !B || !A.keyCompounds || !B.keyCompounds || samePepper(items[i], items[j])) continue;
      const shared = A.keyCompounds.filter((x) => B.keyCompounds.includes(x));
      if (shared.length) add(items[i], items[j], { kind: "compound", type: "congruence", compounds: shared });
    }
  }
  // 3. SPICEography's own pairing lines ("Sage pairs well with thyme in stuffing").
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (!pairable(a) || !pairable(b) || samePepper(a, b)) continue;
      for (const x of idsOf(a)) for (const y of idsOf(b)) {
        const lines = (DATA.editorial || {})[[x, y].sort().join("|")];
        if (lines) add(a, b, { kind: "editorial", type: "editorial", line: lines[0] });
      }
    }
  }
  // 4. Used together in a classic blend.
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (!pairable(a) || !pairable(b) || samePepper(a, b)) continue;
      const names = new Set();
      for (const x of idsOf(a)) for (const y of idsOf(b)) {
        for (const n of blendPairs().get([x, y].sort().join("|")) || []) names.add(n);
      }
      if (names.size) add(a, b, { kind: "blend", type: "blend", blends: [...names] });
    }
  }
  // 5. Used together in PepperScale's own recipes.
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (!pairable(a) || !pairable(b) || samePepper(a, b)) continue;
      const rs = new Set();
      for (const x of idsOf(a)) for (const y of idsOf(b)) {
        for (const r of recipePairs().get([x, y].sort().join("|")) || []) rs.add(r);
      }
      if (rs.size) add(a, b, { kind: "recipe", type: "recipe", recipes: [...rs] });
    }
  }
  // 6. Flavor notes in common, from each ingredient's sources ("both earthy").
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (!pairable(a) || !pairable(b) || samePepper(a, b)) continue;
      const ws = sharedWords(a, b);
      if (ws.length) add(a, b, { kind: "words", type: "words", words: ws });
    }
  }
  // 7. Acid and fat against the heat.
  const heatItems = items.filter((it) => { const g = itemInfo(it); return g && g.shu && g.shu[1] > 0; });
  if (heatItems.length) {
    for (const b of items) {
      const g = itemInfo(b);
      const cat = g ? null : DATA.partnerCategories[nameKey(b.name)];
      const role = (g && g.kind === "acid") || ACID_CATS.has(cat) ? "acid"
        : (g && (g.kind === "oil" || g.kind === "fat")) || FAT_CATS.has(cat) ? "fat" : null;
      if (!role) continue;
      if (links.some((l) => l.type === "contrast" && l.kind === "pepperscale" && (l.a === b || l.b === b))) { linked.add(b.key); continue; }
      links.push({ kind: "rule", type: "contrast", role, a: b, peppers: heatItems });
      linked.add(b.key); heatItems.forEach((h) => linked.add(h.key));
    }
  }

  // Which ingredients the read should expect to connect: everything with flavor.
  // Typed-in ingredients count only when the pairing data knows their name (mango, honey);
  // others (water, stock) are listed as outside our data instead of as unconnected.
  const known = new Set(Object.keys(DATA.partnerCategories));
  const outside = items.filter((it) => !itemInfo(it) && !known.has(nameKey(it.name)));
  const considered = items.filter((it) => {
    const g = itemInfo(it);
    if (!g) return known.has(nameKey(it.name));
    return !(g.kind === "salt" || g.neutral);
  });
  const unlinked = considered.filter((it) => !linked.has(it.key));
  // Shared notes and general rules alone don't make "Good matches".
  const specific = links.filter((l) => l.kind !== "rule" && l.kind !== "words").length;
  let verdict;
  if (considered.length < 2) verdict = "single";
  else if (!links.length) verdict = "none";
  else if (!unlinked.length && specific) verdict = "strong";
  else verdict = "partial";

  return { links, considered, unlinked, outside, verdict };
}

const VERDICT = {
  single: { title: "Add a second ingredient", text: "This needs at least two ingredients with flavor to see what goes together." },
  none: { title: "No matches on record yet", text: "Nothing in our data links these ingredients. That doesn't mean they clash; there's just no record either way. Taste and see." },
  partial: { title: "Some good matches", text: "" },
  strong: { title: "Good matches", text: "Every flavor ingredient has at least one match in the mix." },
};

function joinWords(ws) {
  return ws.length < 3 ? ws.join(" and ") : `${ws.slice(0, -1).join(", ")} and ${ws[ws.length - 1]}`;
}
// The flavor words two ingredients share in their sourced notes ("earthy", "warm").
// Bitter, salty and pungent in common aren't a reason to put two things together.
const NOT_A_REASON = new Set(["Bitter", "Salty", "Pungent"]);
function sharedWords(a, b) {
  const A = itemInfo(a), B = itemInfo(b);
  if (!A || !B || !A.words || !B.words) return [];
  return Object.keys(A.words).filter((w) => B.words[w] && !NOT_A_REASON.has(w)).map((w) => w.toLowerCase());
}
// One plain reason per link.
function reasonOf(l) {
  if (l.kind === "pepperscale") return l.hook;
  if (l.kind === "editorial") return l.line.q;
  if (l.kind === "blend") {
    const n = l.blends.length;
    return n <= 2 ? `Used together in ${joinWords(l.blends)}.`
      : `Used together in ${l.blends.slice(0, 2).join(", ")} and ${n - 2} more classic ${n - 2 > 1 ? "blends" : "blend"}.`;
  }
  if (l.kind === "words") return `Both ${joinWords(l.words)}.`;
  if (l.kind === "recipe") {
    const n = l.recipes.length;
    return n === 1 ? `Used together in PepperScale's ${l.recipes[0].n}.`
      : `Used together in PepperScale's ${l.recipes[0].n} and ${n - 1} more ${n - 1 > 1 ? "recipes" : "recipe"}.`;
  }
  if (l.kind === "compound") {
    const ws = sharedWords(l.a, l.b);
    return ws.length
      ? `Both ${joinWords(ws)}, and they share a key aroma.`
      : "They share a key aroma, so the flavors back each other up.";
  }
  return l.role === "acid"
    ? "The acid brightens the mix and balances the heat."
    : "The fat rounds out the heat so softer flavors come through.";
}
function pairName(l) {
  return l.kind === "rule"
    ? `${labelOf(l.a)} + the heat`
    : `${labelOf(l.a)} + ${labelOf(l.b)}`;
}
// One row per pair: a PepperScale pairing wins over a shared aroma.
function pairRows(links) {
  const order = { pepperscale: 0, editorial: 1, blend: 2, recipe: 3, compound: 4, words: 5, rule: 6 };
  const best = new Map();
  for (const l of links) {
    const k = l.kind === "rule" ? `rule|${l.a.key}` : [l.a.key, l.b.key].sort().join("|");
    const cur = best.get(k);
    if (!cur || order[l.kind] < order[cur.kind]) best.set(k, l);
  }
  return [...best.values()].sort((x, y) => order[x.kind] - order[y.kind]);
}
function linkRow(l) {
  const tip = l.kind === "compound" ? `Shared key aroma compound: ${l.compounds.join(", ")}`
    : l.kind === "blend" && l.blends.length > 2 ? `Classic blends: ${l.blends.join(", ")}`
    : l.kind === "pepperscale" ? (l.near ? `From PepperScale's pepper pairings, listed for ${l.partner.toLowerCase()}.` : "From PepperScale's pepper pairings.")
    : l.kind === "words" ? "Shared flavor notes from each ingredient's sources."
    : l.kind === "editorial" ? "From SPICEography."
    : l.kind === "recipe" && l.recipes.length > 1 ? `PepperScale recipes: ${l.recipes.slice(0, 12).map((r) => r.n).join(", ")}${l.recipes.length > 12 ? "…" : ""}` : null;
  return el("li", tip ? { title: tip } : {},
    el("strong", { text: pairName(l) }),
    el("span", { class: "pl-why", text: ` ${reasonOf(l)}` }),
    l.kind === "editorial" ? el("a", { class: "pl-more", href: l.line.u, target: "_blank", rel: "noopener", text: " More" })
      : l.kind === "recipe" ? el("a", { class: "pl-more", href: l.recipes[0].u, target: "_blank", rel: "noopener", text: " Recipe" }) : null);
}

function hasPepper(c) {
  return c.live.some((it) => { const ing = itemInfo(it); return ing && ing.kind === "capsicum"; });
}

function renderPairing(c) {
  const card = $("#pair-card");
  const r = computePairing(c);
  const head = el("header", { class: "card-head" }, el("h3", { text: "Does it pair?" }));
  if (!c.live.length) {
    fill(card, head, el("p", { class: "hint", text: "Add ingredients to see which ones go together, and why." }));
    return;
  }
  const v = VERDICT[r.verdict];
  const linkedCount = r.considered.length - r.unlinked.length;
  const verdictText = r.verdict === "partial"
    ? `${linkedCount} of ${r.considered.length} flavor ingredients have a match in the mix.`
    : v.text;
  const rows = pairRows(r.links);

  const unl = r.unlinked.length && r.verdict !== "single" && r.verdict !== "none"
    ? el("p", { class: "punlinked" }, el("strong", { text: "No match on record yet: " }),
        r.unlinked.map(labelOf).join(", "),
        ". That doesn't mean a clash; our data just has no record either way.")
    : null;

  const outsideNote = r.outside.length
    ? el("p", { class: "punlinked", text: `Not in our pairing data: ${r.outside.map(labelOf).join(", ")}.` })
    : null;

  fill(card,
    head,
    el("div", { class: `verdict verdict-${r.verdict}` },
      el("div", { class: "verdict-title", text: v.title }),
      el("div", { class: "verdict-text", text: verdictText })),
    rows.length ? el("ul", { class: "plinks" }, rows.slice(0, SHOW_ROWS).map(linkRow)) : null,
    rows.length > SHOW_ROWS ? el("details", { class: "pmore" },
      el("summary", { text: `Show ${rows.length - SHOW_ROWS} more` }),
      el("ul", { class: "plinks" }, rows.slice(SHOW_ROWS).map(linkRow))) : null,
    unl,
    outsideNote,
    el("p", { class: "fine" }, "Matches come from SPICEography's pairing notes, the classic blends on this bench, PepperScale's recipes and ",
      el("a", { href: PAIRING_URL, target: "_blank", rel: "noopener", text: "pepper pairings" }),
      ", and the flavor notes and key aromas in each ingredient's sources. It can't taste the mix or spot a clash."),
    hasPepper(c) && el("p", { class: "fine godeeper" }, "Want the why behind pepper pairings? ",
      el("a", { href: BOOK_URL, target: "_blank", rel: "noopener", text: "Go deeper in The Capsaicin Code" }), "."),
  );
}

// ---------- rendering: kin ----------
function renderKin(c) {
  const ids = new Set(c.live.map((it) => it.id).filter(Boolean));
  // Treat a powder and its pod as the same pepper when looking for kin.
  for (const id of [...ids]) { const ing = BY_ID.get(id); if (ing && ing.parent) ids.add(ing.parent); }
  const box = $("#kin");
  if (!ids.size) { fill(box, el("p", { class: "hint", text: "Commercial sauces and classic blends that share your ingredients show up here." })); return; }
  const nameOf = (id) => (BY_ID.get(id) || {}).name || id;
  const sauces = DATA.sauces.map((s) => ({ s, shared: s.ingredients.filter((i) => ids.has(i)) }))
    .filter((x) => x.shared.length).sort((a, b) => b.shared.length - a.shared.length || a.s.name.localeCompare(b.s.name)).slice(0, 5);
  const blends = DATA.blends.map((b) => {
    const all = new Set(b.versions.flatMap((v) => v.components.map((x) => x.id).filter(Boolean)));
    return { b, shared: [...all].filter((i) => ids.has(i)) };
  }).filter((x) => x.shared.length).sort((a, b) => b.shared.length - a.shared.length || a.b.name.localeCompare(b.b.name)).slice(0, 5);

  const sauceGroup = el("div", { class: "kin-group" }, el("h4", { text: "Commercial sauces with these peppers or spices" }),
    sauces.length ? el("ul", { class: "kin-list" }, sauces.map(({ s, shared }) => el("li", {},
      el("span", {}, el("strong", { text: s.name }), s.styles.length ? el("span", { class: "t-sub", text: ` · ${s.styles.join(", ")}` }) : null),
      el("span", { class: "shared", text: shared.map(nameOf).join(", ") }))))
      : el("p", { class: "hint", text: "None of the label-reviewed sauces share these ingredients." }));
  const blendGroup = el("div", { class: "kin-group" }, el("h4", { text: "Classic blends that use them" }),
    blends.length ? el("ul", { class: "kin-list" }, blends.map(({ b, shared }) => el("li", {},
      el("span", {}, el("strong", { text: b.name }), b.region ? el("span", { class: "t-sub", text: ` · ${b.region}` }) : null),
      el("span", { class: "shared" }, shared.map(nameOf).join(", "), " ",
        el("button", { type: "button", class: "link-btn", text: "Look", onclick: () => openClassic(b.id) })))))
      : el("p", { class: "hint", text: "No classic blend in the library uses these." }));
  const sauceFirst = ["sauce", "hot-sauce", "paste", "finishing-oil"].includes(state.format);
  fill(box, ...(sauceFirst ? [sauceGroup, blendGroup] : [blendGroup, sauceGroup]), kinBookLine(ids));
}

// One optional cookbook line, only when the build gives it a reason. First match wins.
function kinBookLine(ids) {
  let pick = null;
  if (ids.has("capsicum/jalapeno-peppers")) pick = ["Cooking with jalape\u00f1os? ", BOOKS.jalapeno, " has 50 ways to use them."];
  else if (state.format === "sauce" || state.format === "hot-sauce") pick = ["More sauces to make: ", BOOKS.sauces, "."];
  else if (state.startedFrom) pick = ["More dishes from around the world: ", BOOKS.global, "."];
  if (!pick) return null;
  const [lead, book, tail] = pick;
  return el("p", { class: "fine godeeper" }, lead,
    el("a", { href: book.url, target: "_blank", rel: "noopener", text: book.title }), tail, " A PepperScale cookbook.");
}

// ---------- rendering: credits ----------
function renderCredits() {
  const card = $("#credits-card");
  const sf = state.startedFrom;
  if (!sf) { card.hidden = true; return; }
  const b = DATA.blends.find((x) => x.id === sf.blend);
  const v = b && b.versions[sf.version];
  if (!v) { card.hidden = true; return; }
  card.hidden = false;
  fill($("#credits"), 
    el("p", {}, "Started from ", el("strong", { text: `${b.name}: ${v.label}` }), ". ",
      b.url ? el("a", { href: b.url, target: "_blank", rel: "noopener", text: "About this blend on SPICEography" }) : null),
    ...v.credit.map((s) => el("p", {}, "Source: ", s.url
      ? el("a", { href: s.url, target: "_blank", rel: "noopener", text: [s.title, s.publisher].filter(Boolean).join(", ") })
      : [s.title, s.publisher].filter(Boolean).join(", "))),
    v.hasAmounts ? el("p", { class: "hint", text: "Spoon amounts were converted to teaspoons and used as parts by volume. Rows the source counts in pieces (pods, sticks, leaves) need parts set by hand." }) : null,
  );
}

function renderReadout() {
  const c = compute();
  renderHeat(c);
  renderCoverage(c);
  renderBars("words", c.words, 1);
  renderBars("scores", c.scores, 10);
  // Pepper scores only exist for peppers; hide the empty chart for builds without one.
  const noScores = c.live.length > 0 && !c.cov.scores;
  $("#chart-scores").hidden = noScores;
  $("#charts").classList.toggle("one", noScores);
  renderTable(c);
  renderPairing(c);
  renderKin(c);
  renderScaler(c);
}
function renderAll() {
  renderFormats();
  $("#build-name").value = state.name;
  renderRows(compute());
  renderReadout();
  renderCredits();
  renderSaved();
  renderAccount();
}

// ---------- search ----------
let searchIndex = [];
let activeIdx = -1;
function buildIndex() {
  searchIndex = DATA.ingredients.map((i) => ({ ing: i, hay: norm([i.name, ...(i.aliases || []), i.id.split("/")[1].replace(/[-#]/g, " ")].join(" ")) }));
}
function searchFor(q) {
  const n = norm(q).trim();
  if (!n) return [];
  const terms = n.split(/\s+/);
  return searchIndex
    .filter((x) => terms.every((t) => x.hay.includes(t)))
    .map((x) => ({ ...x, rank: norm(x.ing.name).startsWith(n) ? 0 : x.hay.split(" ").some((w) => w.startsWith(terms[0])) ? 1 : 2 }))
    .sort((a, b) => a.rank - b.rank || a.ing.name.length - b.ing.name.length)
    .slice(0, 12).map((x) => x.ing);
}
function renderResults(list) {
  const ul = $("#results");
  const input = $("#search");
  if (!input.value.trim()) { ul.hidden = true; input.setAttribute("aria-expanded", "false"); return; }
  fill(ul, ...(list.length ? list.map((ing, i) => el("li", {
    role: "option", id: `opt-${i}`, "aria-selected": String(i === activeIdx),
    onmousedown: (e) => { e.preventDefault(); addIngredient(ing.id); },
  }, el("span", { text: ing.name }), el("span", { class: "kind" }, KIND_LABEL[ing.kind] || ing.kind, ing.shu ? ` · ${fmtShu(...ing.shu)} SHU` : "")))
    : [el("li", { class: "none", text: "Not in the library. Use \"Add something not in the library\" below." })]));
  ul.hidden = false;
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-activedescendant", activeIdx >= 0 ? `opt-${activeIdx}` : "");
}
function addIngredient(id) {
  const existing = state.items.find((x) => x.id === id);
  if (existing) { toast(`${BY_ID.get(id).name} is already on the bench`); }
  else state.items.push({ key: newKey(), id, parts: 1 });
  $("#search").value = ""; activeIdx = -1; renderResults([]);
  persistDraft(); renderAll();
}
function wireSearch() {
  const input = $("#search");
  let current = [];
  input.addEventListener("input", () => { activeIdx = 0; current = searchFor(input.value); renderResults(current); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { activeIdx = Math.min(current.length - 1, activeIdx + 1); renderResults(current); e.preventDefault(); }
    else if (e.key === "ArrowUp") { activeIdx = Math.max(0, activeIdx - 1); renderResults(current); e.preventDefault(); }
    else if (e.key === "Enter" && current[activeIdx]) { addIngredient(current[activeIdx].id); e.preventDefault(); }
    else if (e.key === "Escape") { input.value = ""; renderResults([]); }
  });
  input.addEventListener("blur", () => setTimeout(() => { $("#results").hidden = true; }, 100));
}

// ---------- classics ----------
function fillBlendSelect() {
  const sel = $("#blend-select");
  fill(sel, ...DATA.blends.map((b) => el("option", { value: b.id, text: b.region ? `${b.name} (${b.region})` : b.name })));
  sel.addEventListener("change", fillVersionSelect);
  $("#version-select").addEventListener("change", renderVersionInfo);
  fillVersionSelect();
}
function fillVersionSelect() {
  const b = DATA.blends.find((x) => x.id === $("#blend-select").value);
  fill($("#version-select"), ...b.versions.map((v, i) => el("option", { value: String(i), text: v.hasAmounts ? v.label : `${v.label} (ingredients only)` })));
  $("#version-select").value = String(bestVersion(b));
  renderVersionInfo();
}
// Open on the version that fills in the most parts: a recipe with amounts
// beats a label that only lists ingredients. Ties keep the library's order.
function bestVersion(b) {
  let best = 0, bestScore = -1;
  b.versions.forEach((v, i) => {
    const score = v.hasAmounts ? v.components.filter((c) => c.q != null).length / Math.max(1, v.components.length) : 0;
    if (score > bestScore) { best = i; bestScore = score; }
  });
  return best;
}
function renderVersionInfo() {
  const b = DATA.blends.find((x) => x.id === $("#blend-select").value);
  const v = b.versions[+$("#version-select").value];
  fill($("#version-info"), 
    el("span", { class: "tag", text: v.hasAmounts ? "has amounts" : "ingredients only" }),
    `${v.components.length} ingredients`,
    v.credit.length ? el("div", {}, "Source: ", v.credit.map((s) => [s.title, s.publisher].filter(Boolean).join(", ")).join("; ")) : null,
    v.note ? el("div", { text: v.note }) : null,
  );
}
function openClassic(blendId) {
  $("#classics").open = true;
  $("#blend-select").value = blendId;
  fillVersionSelect();
  $("#classics").scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function loadClassic() {
  const b = DATA.blends.find((x) => x.id === $("#blend-select").value);
  const vi = +$("#version-select").value;
  const v = b.versions[vi];
  if (state.items.length && !confirmReplace()) return;
  const items = [];
  for (const comp of v.components) {
    const id = comp.id && BY_ID.has(comp.id) ? comp.id : null;
    if (id && items.some((x) => x.id === id)) continue;
    const parts = comp.q != null ? Math.round(comp.q * 1000) / 1000 : null;
    items.push({ key: newKey(), id, name: id ? undefined : comp.raw, parts,
      note: v.hasAmounts && comp.q == null ? (comp.amount || "no amount given") : undefined });
  }
  state = { format: "blend", name: b.name, items, startedFrom: { blend: b.id, version: vi } };
  persistDraft(); renderAll();
  const missing = items.filter((x) => x.parts == null).length;
  if (!v.hasAmounts) {
    const other = b.versions.some((x) => x.hasAmounts);
    toast(other ? "This version lists ingredients without amounts. Pick a version without \"ingredients only\" to get parts, or set them to taste."
      : "No version of this blend in the library has amounts yet. Set parts to taste.");
  } else if (missing) {
    toast(`${missing} ingredient${missing === 1 ? "" : "s"} came as a count or "to taste" (shown under the name). Set ${missing === 1 ? "its" : "their"} parts by hand.`);
  }
}
let pendingReplace = 0;
function confirmReplace() {
  // Two-click confirm without a browser dialog.
  const now = Date.now();
  if (now - pendingReplace < 4000) { pendingReplace = 0; return true; }
  pendingReplace = now;
  toast("This replaces your bench. Click Load again to confirm.");
  return false;
}

// ---------- other ingredients ----------
function addOther() {
  const row = el("li", { class: "row" });
  const input = el("input", { type: "text", placeholder: "e.g. white vinegar", "aria-label": "Ingredient name", style: "width:100%;font:15px var(--sans);padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:var(--paper)" });
  let done = false;
  const commit = () => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    if (name) { state.items.push({ key: newKey(), id: null, name: name.slice(0, 60), parts: 1 }); persistDraft(); }
    renderAll();
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") { done = true; renderAll(); } });
  input.addEventListener("blur", commit);
  row.append(el("div", { class: "row-name" }, input), el("span"), el("span"), el("span"));
  $("#rows").append(row);
  $("#rows-empty").hidden = true;
  input.focus();
}

// ---------- save, share ----------
const DRAFT_KEY = "eh-bench-draft";
const SAVED_KEY = "eh-bench-saved";
function serialize(s) {
  const o = { f: s.format, n: s.name, i: s.items.map((it) => [it.id || `~${it.name}`, it.parts, it.note || 0]), s: s.startedFrom ? [s.startedFrom.blend, s.startedFrom.version] : 0 };
  if (s.notes) o.m = s.notes;
  if (s.batch) o.q = [s.batch.amount, s.batch.unit];
  return o;
}
function deserialize(o) {
  const items = (o.i || []).map(([ref, parts, note]) => {
    const isCustom = typeof ref === "string" && ref.startsWith("~");
    const id = isCustom ? null : (BY_ID.has(ref) ? ref : null);
    if (!isCustom && !id) return null;
    return { key: newKey(), id, name: isCustom ? ref.slice(1) : undefined, parts: typeof parts === "number" ? parts : null, note: note || undefined };
  }).filter(Boolean);
  return { format: FORMATS.some((f) => f.id === o.f) ? o.f : "sauce", name: String(o.n || "Untitled build").slice(0, 80), items,
    startedFrom: Array.isArray(o.s) ? { blend: o.s[0], version: o.s[1] } : null,
    notes: typeof o.m === "string" ? o.m.slice(0, NOTES_MAX) : "",
    batch: Array.isArray(o.q) && o.q[0] > 0 && UNITS[o.q[1]] ? { amount: +o.q[0], unit: o.q[1] } : null };
}
function persistDraft() { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(serialize(state))); } catch {} }
function readSaved() { try { return JSON.parse(localStorage.getItem(SAVED_KEY)) || []; } catch { return []; } }
function writeSaved(list) { try { localStorage.setItem(SAVED_KEY, JSON.stringify(list)); } catch {} }
async function saveBuild() {
  if (PRO.cloud) return saveToCloud();
  const all = readSaved();
  const list = all.filter((x) => x.n !== state.name);
  // Free keeps FREE_SAVE_LIMIT builds in this browser. Saving over a build with the same
  // name always works, and nothing already saved is ever deleted by the cap.
  if (!PRO.pro && list.length === all.length && all.length >= FREE_SAVE_LIMIT) {
    toast(`Free keeps ${FREE_SAVE_LIMIT} saved builds in this browser. Delete one to save this, or give it the name of one you want to replace.`);
    $("#saved-wrap").open = true;
    return;
  }
  list.unshift({ ...serialize(state), at: new Date().toISOString() });
  writeSaved(list.slice(0, 50));
  renderSaved(); toast(`Saved "${state.name}"`);
}
function renderSaved() {
  if (PRO.cloud) return renderCloudSaved();
  const list = readSaved();
  $("#saved-count").textContent = list.length ? (PRO.pro ? `(${list.length})` : `(${list.length} of ${FREE_SAVE_LIMIT})`) : "";
  $("#saved-hint").textContent = PRO.pro
    ? "Saved in this browser only. Sign in with a Pro account to save builds to your account."
    : `Saved in this browser only. Free keeps ${FREE_SAVE_LIMIT}; Pro keeps every build on every device.`;
  fill($("#saved"), ...(list.length ? list.map((s) => el("li", {},
    el("button", { type: "button", class: "link-btn", text: s.n, onclick: () => { state = deserialize(s); persistDraft(); renderAll(); } }),
    el("button", { type: "button", class: "rm", "aria-label": `Delete ${s.n}`, text: "×", onclick: () => { writeSaved(readSaved().filter((x) => x.n !== s.n)); renderSaved(); } })))
    : [el("li", { class: "hint", text: "Nothing saved yet." })]));
}
// ---------- Pro: account and cloud saves ----------
async function refreshCloud() {
  try { CLOUD = await listCloudBuilds(); } catch (err) { CLOUD = CLOUD || []; toast(err.message); }
}
async function saveToCloud() {
  const name = state.name || "Untitled build";
  const same = (CLOUD || []).find((b) => b.name === name);
  try {
    await putCloudBuild(same ? same.id : newBuildId(), name, serialize(state));
    await refreshCloud();
    renderSaved(); toast(`Saved "${name}" to your account`);
  } catch (err) { toast(err.message); }
}
async function copyLocalToCloud() {
  const local = readSaved();
  const names = new Set((CLOUD || []).map((b) => b.name)); // skip names already in the account
  let n = 0;
  try {
    for (const b of local) {
      if (names.has(b.n)) continue;
      await putCloudBuild(newBuildId(), b.n, b);
      n++;
    }
  } catch (err) { toast(err.message); }
  await refreshCloud();
  renderSaved();
  toast(n ? `Copied ${n} build${n === 1 ? "" : "s"} to your account. They're still in this browser too.` : "Those builds are already in your account.");
}
function renderCloudSaved() {
  const list = CLOUD || [];
  $("#saved-count").textContent = list.length ? `(${list.length})` : "";
  const inCloud = new Set(list.map((b) => b.name));
  const local = readSaved().filter((b) => !inCloud.has(b.n));
  $("#saved-hint").textContent = "Saved to your account, so they show up on any device where you sign in.";
  fill($("#saved"),
    ...(list.length ? list.map((b) => el("li", {},
      el("button", { type: "button", class: "link-btn", text: b.name, onclick: () => { state = deserialize(b.data || {}); persistDraft(); renderAll(); } }),
      el("button", { type: "button", class: "rm", "aria-label": `Delete ${b.name}`, text: "×", onclick: async () => {
        try { await deleteCloudBuild(b.id); CLOUD = CLOUD.filter((x) => x.id !== b.id); renderSaved(); } catch (err) { toast(err.message); }
      } })))
      : [el("li", { class: "hint", text: "Nothing saved to your account yet." })]),
    local.length ? el("li", {}, el("button", { type: "button", class: "link-btn", onclick: copyLocalToCloud,
      text: `Copy ${local.length} build${local.length === 1 ? "" : "s"} saved in this browser to your account` })) : null);
}

function renderAccount() {
  const box = $("#account");
  if (!box) return;
  if (PRO.signedIn) {
    fill(box,
      el("span", { class: "account-email", text: PRO.email }),
      PRO.cloud ? el("span", { class: "pro-tag", text: "Pro" }) : null,
      PRO.cloud ? el("a", { class: "link-btn", href: "/cancel/", text: "Manage Pro" }) : null,
      el("button", { type: "button", class: "link-btn", text: "Sign out", onclick: async () => {
        try { await signOut(); } catch {}
        PRO = await proStatus({ refresh: true }); CLOUD = null; renderAll(); toast("Signed out");
      } }));
  } else {
    fill(box, el("button", { type: "button", class: "btn", text: "Sign in", onclick: openSignIn }));
  }
}

let signinEmail = "";
function signinError(msg) {
  const p = $("#signin-error");
  p.textContent = msg || ""; p.hidden = !msg;
}
function openSignIn(note) {
  signinError("");
  const n = $("#signin-note");
  n.textContent = typeof note === "string" ? note : ""; n.hidden = typeof note !== "string";
  $("#signin-email-form").hidden = false;
  $("#signin-code-form").hidden = true;
  $("#signin-dialog").showModal();
  $("#signin-email").focus();
}
function wireSignIn() {
  $("#signin-close").addEventListener("click", () => $("#signin-dialog").close());
  $("#signin-back").addEventListener("click", openSignIn);
  $("#signin-email-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.submitter; if (btn) btn.disabled = true;
    signinError("");
    signinEmail = $("#signin-email").value.trim();
    try {
      await startSignIn(signinEmail);
      $("#signin-sent").textContent = `We sent a code to ${signinEmail}. It works for 15 minutes. Check spam if it isn't there in a minute.`;
      $("#signin-email-form").hidden = true;
      $("#signin-code-form").hidden = false;
      $("#signin-code").value = "";
      $("#signin-code").focus();
    } catch (err) { signinError(err.message); }
    if (btn) btn.disabled = false;
  });
  $("#signin-code-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.submitter; if (btn) btn.disabled = true;
    signinError("");
    try {
      await verifySignIn(signinEmail, $("#signin-code").value);
      PRO = await proStatus({ refresh: true });
      if (PRO.cloud) await refreshCloud();
      $("#signin-dialog").close();
      renderAll();
      toast(PRO.cloud ? "Signed in. Your builds now save to your account." : "Signed in. This email doesn't have Pro, so saves stay in this browser.");
    } catch (err) { signinError(err.message); }
    if (btn) btn.disabled = false;
  });
}

function b64urlEncode(str) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(str))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
}
async function shareLink() {
  const url = `${location.origin}${location.pathname}#b=${b64urlEncode(JSON.stringify(serialize(state)))}`;
  history.replaceState(null, "", url);
  try { await navigator.clipboard.writeText(url); toast("Link copied"); } catch { toast("Link is in the address bar"); }
}
function loadFromHash() {
  const m = location.hash.match(/#b=([A-Za-z0-9_-]+)/);
  if (!m) return false;
  try { state = deserialize(JSON.parse(b64urlDecode(m[1]))); return true; } catch { return false; }
}

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

// ---------- Pro: batch scaler ----------
// Turns parts into weights for a batch size. Weights only: the scaler never gives
// yield, shelf life, pH or any safety reading.
const UNITS = {
  g: { label: "grams", short: "g", grams: 1 },
  kg: { label: "kilograms", short: "kg", grams: 1000 },
  oz: { label: "ounces", short: "oz", grams: 28.349523125 },
  lb: { label: "pounds", short: "lb", grams: 453.59237 },
};
const NOTES_MAX = 2000;

function fmtWeight(grams, unit) {
  // Metric batches read in grams, imperial batches in ounces.
  if (unit === "g" || unit === "kg") {
    const v = grams < 10 ? Math.round(grams * 10) / 10 : Math.round(grams);
    return `${v.toLocaleString("en-US")} g`;
  }
  const oz = grams / UNITS.oz.grams;
  const v = oz < 1 ? Math.round(oz * 100) / 100 : Math.round(oz * 10) / 10;
  return `${v.toLocaleString("en-US")} oz`;
}

// Parts loaded from a classic's spoon amounts are teaspoons (volume), not weight.
function partsAreVolume() {
  const sf = state.startedFrom;
  if (!sf) return false;
  const b = DATA.blends.find((x) => x.id === sf.blend);
  const v = b && b.versions[sf.version];
  return !!(v && v.hasAmounts);
}

// Returns { rows: [{ it, name, grams }], unset: [names], unit, amount } or null.
function scaleBatch(c) {
  const b = state.batch;
  if (!b || !(b.amount > 0) || !c.total) return null;
  const totalG = b.amount * UNITS[b.unit].grams;
  const rows = c.live.map((it) => ({ it, name: itemName(it), grams: totalG * (it.parts / c.total) }));
  const unset = state.items.filter((it) => it.parts == null).map(itemName);
  return { rows, unset, unit: b.unit, amount: b.amount };
}
function itemName(it) {
  const ing = itemInfo(it);
  return ing ? ing.name : it.name;
}

function proLocked(what) {
  return el("div", { class: "pro-locked" },
    el("p", { text: what }),
    el("p", { class: "hint" }, `Part of Flavor Architect Pro (${PRO_PRICE}). `,
      el("a", { href: "/#pricing", text: "Get Pro" })));
}

function renderScaler(c) {
  const box = $("#scaler");
  $("#scaler-tag").textContent = PRO.source === "preview" ? "Pro preview" : "Pro";
  if (!PRO.pro) {
    fill(box, proLocked("Type a batch size and get the weight of every ingredient, in grams or ounces."));
    return;
  }
  const b = state.batch || { amount: "", unit: "g" };
  const amount = el("input", { type: "number", min: "0", step: "any", inputmode: "decimal", id: "batch-amount",
    value: b.amount || "", placeholder: "e.g. 500", "aria-label": "Batch size" });
  const unit = el("select", { id: "batch-unit", "aria-label": "Batch unit" },
    Object.entries(UNITS).map(([k, u]) => el("option", { value: k, selected: k === b.unit, text: u.label })));
  const update = () => {
    const v = parseFloat(amount.value);
    state.batch = Number.isFinite(v) && v > 0 ? { amount: v, unit: unit.value } : (unit.value !== "g" ? { amount: 0, unit: unit.value } : null);
    persistDraft();
    fill($("#scaler-out"), scalerOutput(compute()));
  };
  amount.addEventListener("input", update);
  unit.addEventListener("change", update);
  fill(box,
    el("div", { class: "scaler-in" }, el("label", { for: "batch-amount", class: "label", text: "Batch size" }), amount, unit),
    el("div", { id: "scaler-out" }, scalerOutput(c)));
}
function scalerOutput(c) {
  if (!c.live.length) return el("p", { class: "hint", text: "Add ingredients with parts, then type a batch size." });
  const s = scaleBatch(c);
  if (!s) return el("p", { class: "hint", text: "Type how much you want to make in total. Each ingredient's weight follows its share of the parts." });
  return el("div", {},
    el("table", { class: "scale-table" },
      el("thead", {}, el("tr", {}, el("th", { text: "Ingredient" }), el("th", { text: "Parts" }), el("th", { text: "Weight" }))),
      el("tbody", {}, s.rows.map((r) => el("tr", {},
        el("td", { text: r.name }), el("td", { text: String(r.it.parts) }), el("td", { text: fmtWeight(r.grams, s.unit) }))))),
    partsAreVolume() ? el("p", { class: "warn-line", text: "This build's parts came from spoon amounts, which measure volume, so these weights treat a teaspoon of each spice as weighing the same. They won't. Weigh a batch and set the parts by weight for true numbers." }) : null,
    s.unset.length ? el("p", { class: "warn-line", text: `Left out until you set parts: ${s.unset.join(", ")}.` }) : null,
    el("p", { class: "fine", text: "Weights read the parts as weight. If you set any parts by volume (cups, spoons), weigh those ingredients instead." }));
}

// ---------- Pro: recipe card ----------
// A printable card of the build. It carries the amounts, the maker's notes and every
// credit. It carries no Amazon links, prices or popularity figures, and no yield,
// shelf-life, pH or safety fields.
function openRecipeCard() {
  const dlg = $("#card-dialog");
  const body = $("#card-dialog-body");
  if (!PRO.pro) {
    fill(body, proLocked("Print a clean card of any build, or save it as a PDF, with amounts, your notes and the sources."));
    dlg.showModal();
    return;
  }
  const notes = el("textarea", { id: "card-notes", rows: "5", maxlength: String(NOTES_MAX),
    placeholder: "Method, what you'd change next time, how it tasted…" });
  notes.value = state.notes || "";
  const preview = el("div", { class: "card-preview" });
  const redraw = () => fill(preview, recipeCard());
  notes.addEventListener("input", () => { state.notes = notes.value; persistDraft(); redraw(); });
  redraw();
  fill(body,
    el("label", { for: "card-notes", class: "label", text: "Your notes (printed on the card)" }), notes,
    el("p", { class: "hint", text: state.batch && state.batch.amount > 0
      ? "Weights come from the batch scaler." : "Set a batch size in the batch scaler to print weights too." }),
    preview,
    el("div", { class: "card-actions" },
      el("button", { type: "button", class: "btn btn-ember", text: "Print or save as PDF", onclick: printCard }),
      el("span", { class: "hint", text: "To get a PDF, choose \"Save as PDF\" in the print window." })));
  dlg.showModal();
}

function recipeCard() {
  const c = compute();
  const s = scaleBatch(c);
  const fmt = FORMATS.find((f) => f.id === state.format);
  const grams = new Map(s ? s.rows.map((r) => [r.it.key, r.grams]) : []);
  const rows = state.items.map((it) => el("tr", {},
    el("td", { text: itemName(it) }),
    el("td", { text: it.parts == null ? "not set" : String(it.parts) }),
    el("td", { text: c.share.get(it.key) ? fmtPct(c.share.get(it.key)) : "–" }),
    s ? el("td", { text: grams.has(it.key) ? fmtWeight(grams.get(it.key), s.unit) : "–" }) : null));
  const h = c.heat;
  const heatLine = h.peppers
    ? `Heat, rough estimate: ${fmtShu(sig2(h.min), sig2(h.max))} SHU, from each pepper's PepperScale range diluted by its share of the parts.${h.left.length ? ` Not counted: ${h.left.map((x) => x.name).join(", ")}.` : ""}`
    : null;
  return el("article", { class: "recipe-card" },
    el("header", {},
      el("p", { class: "rc-kind", text: fmt ? fmt.label : "" }),
      el("h2", { text: state.name || "Untitled build" }),
      s ? el("p", { class: "rc-batch", text: `Batch: ${s.amount.toLocaleString("en-US")} ${UNITS[s.unit].short}` }) : null),
    state.items.length
      ? el("table", { class: "rc-table" },
        el("thead", {}, el("tr", {}, el("th", { text: "Ingredient" }), el("th", { text: "Parts" }), el("th", { text: "Share" }), s ? el("th", { text: "Weight" }) : null)),
        el("tbody", {}, rows))
      : el("p", { text: "No ingredients yet." }),
    s && partsAreVolume() ? el("p", { class: "rc-small", text: "Parts came from spoon amounts (volume); weights treat them as weight." }) : null,
    heatLine ? el("p", { class: "rc-small", text: heatLine }) : null,
    state.notes ? el("section", { class: "rc-notes" }, el("h3", { text: "Notes" }), el("p", { text: state.notes })) : null,
    el("section", { class: "rc-credits" }, el("h3", { text: "Sources" }), cardCredits()),
    el("footer", {},
      el("p", { text: `Made on the Flavor Architect flavor bench · ${new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}` }),
      el("p", { text: "Flavor and heat readings only. This card is not a guide to bottling, canning or storing; take that to a process authority." })));
}

// Credits travel with the card: the classic it started from, and each ingredient's sources.
function cardCredits() {
  const lines = [];
  const sf = state.startedFrom;
  const b = sf && DATA.blends.find((x) => x.id === sf.blend);
  const v = b && b.versions[sf.version];
  if (v) {
    lines.push(el("li", { text: `Started from ${b.name}: ${v.label}.${b.url ? ` ${b.url}` : ""}` }));
    for (const src of v.credit) lines.push(el("li", { text: [src.title, src.publisher, src.url].filter(Boolean).join(", ") }));
  }
  const seen = new Set();
  for (const it of state.items) {
    const ing = itemInfo(it);
    if (!ing) continue;
    const site = ing.site === "pepperscale" ? "PepperScale" : ing.site === "spiceography" ? "SPICEography" : null;
    if (site && ing.url && !seen.has(ing.url)) { seen.add(ing.url); lines.push(el("li", { text: `${ing.name}: ${site}, ${ing.url}` })); }
    for (const cr of ing.credit || []) {
      const key = `${ing.id}|${cr.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push(el("li", { text: `${ing.name} notes: ${[cr.publisher, cr.url].filter(Boolean).join(", ")}` }));
    }
  }
  lines.push(el("li", { text: "Pepper data from PepperScale (pepperscale.com); herb, spice and blend data from SPICEography (spiceography.com)." }));
  return el("ul", {}, lines);
}

function printCard() {
  fill($("#print-card"), recipeCard());
  $("#card-dialog").close();
  document.body.classList.add("printing-card");
  window.print();
}

// ---------- boot ----------
async function boot() {
  const res = await fetch("/data/bench.json");
  DATA = await res.json();
  DIRS = DATA.directions; BANDS = DATA.heatBands;
  BY_ID = new Map(DATA.ingredients.map((i) => [i.id, i]));
  // Affiliate links are optional: the bench works the same if this file is missing.
  try { const a = await fetch("/data/amazon-links.json"); if (a.ok) AMAZON = (await a.json()).links || {}; } catch {}
  PRO = await proStatus();
  if (PRO.cloud) await refreshCloud();
  buildIndex();
  if (!loadFromHash()) {
    try { const d = localStorage.getItem(DRAFT_KEY); if (d) state = deserialize(JSON.parse(d)); } catch {}
  }
  wireSearch();
  fillBlendSelect();
  $("#btn-load").addEventListener("click", loadClassic);
  $("#btn-other").addEventListener("click", addOther);
  $("#btn-save").addEventListener("click", saveBuild);
  $("#btn-share").addEventListener("click", shareLink);
  $("#btn-card").addEventListener("click", openRecipeCard);
  wireSignIn();
  $("#card-close").addEventListener("click", () => $("#card-dialog").close());
  window.addEventListener("afterprint", () => document.body.classList.remove("printing-card"));
  $("#btn-clear").addEventListener("click", () => {
    if (!state.items.length || confirmReplace()) { state = { ...blankState(), format: state.format }; persistDraft(); renderAll(); }
  });
  $("#build-name").addEventListener("input", (e) => { state.name = e.target.value || "Untitled build"; persistDraft(); });
  $("#btn-table").addEventListener("click", (e) => {
    tableMode = !tableMode;
    e.target.setAttribute("aria-pressed", String(tableMode));
    e.target.textContent = tableMode ? "Show as chart" : "Show as table";
    $("#charts").hidden = tableMode; $("#table-view").hidden = !tableMode;
  });
  window.addEventListener("scroll", hideTip, { passive: true });
  renderAll();
  welcomeBack();
}
// Zylvie sends buyers here after they pay (/bench/?welcome=pro).
function welcomeBack() {
  const params = new URLSearchParams(location.search);
  if (params.get("welcome") !== "pro") return;
  params.delete("welcome");
  const q = params.toString();
  history.replaceState(null, "", location.pathname + (q ? `?${q}` : "") + location.hash);
  if (PRO.cloud) { toast("Thanks for getting Pro. It's on for this account."); return; }
  openSignIn("Thanks for getting Pro. Sign in with the email address you paid with to turn it on.");
}
boot().catch((err) => {
  console.error(err);
  document.querySelector("#bench").prepend(el("p", { class: "empty", text: "The bench couldn't load its data. Try reloading." }));
});
