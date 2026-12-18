// Flavor Architect flavor bench (prototype).
// Reads /data/bench.json (built from the merged dataset by app/scripts/build_bench_data.py)
// and computes everything in the browser. Nothing is sent anywhere.

const FORMATS = [
  { id: "hot-sauce", label: "Hot sauce",
    hint: "Start with your peppers, then add your base: vinegar, lime juice, oil, tomato paste, onion and sugar are in the library. Add anything else (fruit, water) as another ingredient so the heat estimate accounts for it." },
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
  acid: "Base · acid", oil: "Base · oil", paste: "Base · paste", sweetener: "Base · sweetener",
};
// Sequential ember ramp, light to dark, one step per heat band.
const BAND_COLORS = ["#F1E4D0", "#F6C27A", "#EFA04F", "#D9662B", "#B2441B", "#7E2A12"];
const BAND_TOP = 3_200_000; // upper end of the meter's last band (hottest spine pepper is ~3,000,000)

let DATA, BY_ID, DIRS, BANDS;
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
  return { format: "hot-sauce", name: "Untitled build", items: [], startedFrom: null };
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
    else if (ing && ing.neutral) { covNeutral += s; neutral.push(ing.name); }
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
  $("#format-hint").textContent = FORMATS.find((f) => f.id === state.format).hint;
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
      ing && ing.credit && ing.credit.length ? el("span", {}, "Notes from ",
        ing.credit.flatMap((c, i) => [i ? ", " : "", el("a", { href: c.url, target: "_blank", rel: "noopener", text: c.publisher })])) : null,
      it.note ? el("span", { class: "warn", text: `source: "${it.note}"` }) : null,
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
  if (c.cov.neutral) parts.push(`${fmtPct(c.cov.neutral)} is neutral and adds no flavor direction (${c.cov.neutralNames.join(", ")})`);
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
  const sauceFirst = ["hot-sauce", "paste", "finishing-oil"].includes(state.format);
  fill(box, ...(sauceFirst ? [sauceGroup, blendGroup] : [blendGroup, sauceGroup]));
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
  renderTable(c);
  renderKin(c);
}
function renderAll() {
  renderFormats();
  $("#build-name").value = state.name;
  renderRows(compute());
  renderReadout();
  renderCredits();
  renderSaved();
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
  return { f: s.format, n: s.name, i: s.items.map((it) => [it.id || `~${it.name}`, it.parts, it.note || 0]), s: s.startedFrom ? [s.startedFrom.blend, s.startedFrom.version] : 0 };
}
function deserialize(o) {
  const items = (o.i || []).map(([ref, parts, note]) => {
    const isCustom = typeof ref === "string" && ref.startsWith("~");
    const id = isCustom ? null : (BY_ID.has(ref) ? ref : null);
    if (!isCustom && !id) return null;
    return { key: newKey(), id, name: isCustom ? ref.slice(1) : undefined, parts: typeof parts === "number" ? parts : null, note: note || undefined };
  }).filter(Boolean);
  return { format: FORMATS.some((f) => f.id === o.f) ? o.f : "hot-sauce", name: String(o.n || "Untitled build").slice(0, 80), items,
    startedFrom: Array.isArray(o.s) ? { blend: o.s[0], version: o.s[1] } : null };
}
function persistDraft() { try { localStorage.setItem(DRAFT_KEY, JSON.stringify(serialize(state))); } catch {} }
function readSaved() { try { return JSON.parse(localStorage.getItem(SAVED_KEY)) || []; } catch { return []; } }
function writeSaved(list) { try { localStorage.setItem(SAVED_KEY, JSON.stringify(list)); } catch {} }
function saveBuild() {
  const list = readSaved().filter((x) => x.n !== state.name);
  list.unshift({ ...serialize(state), at: new Date().toISOString() });
  writeSaved(list.slice(0, 50));
  renderSaved(); toast(`Saved "${state.name}"`);
}
function renderSaved() {
  const list = readSaved();
  $("#saved-count").textContent = list.length ? `(${list.length})` : "";
  fill($("#saved"), ...(list.length ? list.map((s) => el("li", {},
    el("button", { type: "button", class: "link-btn", text: s.n, onclick: () => { state = deserialize(s); persistDraft(); renderAll(); } }),
    el("button", { type: "button", class: "rm", "aria-label": `Delete ${s.n}`, text: "×", onclick: () => { writeSaved(readSaved().filter((x) => x.n !== s.n)); renderSaved(); } })))
    : [el("li", { class: "hint", text: "Nothing saved yet." })]));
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

// ---------- boot ----------
async function boot() {
  const res = await fetch("/data/bench.json");
  DATA = await res.json();
  DIRS = DATA.directions; BANDS = DATA.heatBands;
  BY_ID = new Map(DATA.ingredients.map((i) => [i.id, i]));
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
}
boot().catch((err) => {
  console.error(err);
  document.querySelector("#bench").prepend(el("p", { class: "empty", text: "The bench couldn't load its data. Try reloading." }));
});
