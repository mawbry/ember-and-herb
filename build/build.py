#!/usr/bin/env python3
"""
Ember and Herb merged flavor dataset builder.

Reads PepperScale and SPICEography (read-only), plus the hand-authored base
files in sources/bases/ (vinegars, oils, pastes, sweeteners...), and writes the
merged dataset to data/. Nothing is invented here: every value comes from a
file in one of the two repos or from a base file, where each word carries its
quote and source. The only derived values are
  - the 14-direction mapping of flavor words (DIRECTIONS dictionary below),
  - the per-direction word counts (0-3, same rule as the Spice Lab gauge),
  - the crosswalk of PepperScale's 8 axes onto the 14 directions.
Each derived value says how it was derived.

Approved decisions this build follows (Matt, 14-15 Dec 2026):
  - SHU conflicts: PepperScale's range is the headline for capsicum; every
    other sourced figure stays on file as a claim.
  - 14 flavor directions plus Heat. Heat comes from SHU only and is never
    counted in Pungent.
  - Sourced words (evidence layer) are kept apart from 0-10 scores.
  - Forms (powder, flakes...) are children of their pepper.
  - PepperScale 0-10 scores ship as-is, labelled "editorial estimate".
  - Ingredients with no flavor words show an empty state (no estimates).
  - The 64 blend versions with a named source's exact amounts stay free
    with credit and are left out of Pro.
  - The 5 ckbk-sourced versions with amounts are excluded.
  - SPICEography "basic version" blends (house: true, Matt 18 Dec 2026) are
    SPICEography's own proportions, so they are not held out of Pro.
  - No food-safety or shelf-life data: safety limits, contaminant figures,
    storage and shelf-life rows are not imported.

Bases (Matt, 17 Dec 2026): sourced words only, no 0-10 scores, no SHU, no
pH, acidity, shelf-life or canning data. A base marked `neutral` (a source
calls it neutral) dilutes the mix and adds no flavor direction.

Usage:
  python3 build/build.py --pepperscale PATH --spiceography PATH [--bases DIR] [--out DIR]
"""

import argparse
import datetime
import hashlib
import json
import os
import re
import sys
from collections import Counter, defaultdict

import yaml

# ---------------------------------------------------------------------------
# Flavor directions
# ---------------------------------------------------------------------------
DIRECTIONS = ["Sweet", "Fruity", "Bright", "Sour", "Green", "Floral", "Warm",
              "Cooling", "Earthy", "Savory", "Rich", "Smoky", "Salty", "Bitter", "Pungent"]

# Word -> direction dictionary. Adapted from the Spice Lab's TERM_AXES
# (spiceography src/lib/lab.ts) with these changes for the 14 directions:
#   - fruit words move from Sweet to Fruity; citrus stays in Bright
#   - Herbal is renamed Green
#   - umami/savory/meaty/brothy words move from Earthy to Savory
#   - "must" only matches musty (it used to match mustard)
#   - capsaicin heat words (hot, heat, fiery, burn) never count in Pungent
#   - added 18 Dec 2026 (Matt): "tang" (tanginess) -> Sour, "sugar" (burnt-sugar) -> Sweet,
#     "nutlike"/"barrel" -> Earthy; "burnt" no longer counts as capsaicin heat
#   - Rich added 18 Dec 2026 as a 15th direction (Matt): creamy, rich, milky, buttery
TERM_DIRECTIONS = [
    (r"^(warm|warming|spicy|spicier|spice-like|cinnamon|cassia|clove|clove-like|cinnamon-like|baking spice|curry|nutmeg)", ["Warm"]),
    (r"(citrus|lemon|lime|orange|zest|bright|bergamot|grapefruit|tangerine)", ["Bright"]),
    (r"(floral|flower|\brose\b|lavender|perfum|violet|jasmine|soapy|cologne)", ["Floral"]),
    (r"(sweet|anise|licorice|liquorice|vanilla|honey|caramel|maple|molasses|marshmallow|tonka|almond|marzipan|chocolate|coffee|butterscotch|candy|sugar)", ["Sweet"]),
    (r"(fruit|apple|raisin|berry|berries|tropical|cherry|mango|peach|apricot|plum|prune|pineapple)", ["Fruity"]),
    (r"(herb|grass|green|leafy|hay|vegeta|celery|parsley|lovage|basil|tarragon|sage|rosemary|thyme|oregano|coriander|chive|fennel|fresh|pine|piny|resin|balsam|cucumber|\btea\b|refreshing|crisp)", ["Green"]),
    (r"(cool|cold|mint|menthol|camphor|eucalypt)", ["Cooling"]),
    (r"(earth|musk|\bmusty\b|woody|nutty|toast|roast|mushroom|leather|tobacco|malty|fetid|fecal|mold|ferment|nutlike|nut-like|barrel)", ["Earthy"]),
    (r"(savory|savoury|umami|meaty|brothy|fish|glutamate)", ["Savory"]),
    (r"(creamy|\brich\b|richness|milky|buttery|\bbutter\b)", ["Rich"]),
    (r"(smok|charred|campfire|tarry)", ["Smoky"]),
    (r"(salt|briny|mineral)", ["Salty"]),
    (r"(sour|tart|tang|acid|vinegar)", ["Sour"]),
    (r"(bitter|astring|medicinal|medical|harsh|tannic|tannin)", ["Bitter"]),
    (r"(pungen|pepper|sharp|numb|tingl|biting|horseradish|radish|mustard|sulfur|sulphur|eggy|garlic|onion|allium|bite|ginger)", ["Pungent"]),
]
HEAT_WORDS = r"(\bhot\b|heat|fiery|burn(?!t))"  # capsaicin-type heat: Pungent only for non-capsicum


def word_directions(term, capsicum):
    t = term.lower().strip()
    if re.match(r"^(less|not|no|non|without)\b", t):
        return []
    if "bell pepper" in t:
        return ["Green"]
    out = []
    for rx, dirs in TERM_DIRECTIONS:
        if re.search(rx, t):
            for d in dirs:
                if d == "Pungent" and capsicum and re.fullmatch(r"(pepper|peppery)", t):
                    # "peppery" on a chile is ambiguous with heat; leave it out
                    continue
                if d not in out:
                    out.append(d)
    if not capsicum and re.search(HEAT_WORDS, t) and "Pungent" not in out:
        out.append("Pungent")
    return out


# PepperScale 8 axes -> 14 directions (crosswalk in the audit doc).
CLEAN_AXES = {"sweet": "Sweet", "fruity": "Fruity", "bitter": "Bitter",
              "smoky": "Smoky", "earthy": "Earthy", "floral": "Floral",
              "fresh": "Green"}
SOUR_TAGS = {"tart", "tangy"}
BRIGHT_TAGS = {"citrusy", "bright"}

# ---------------------------------------------------------------------------
# Spice Lab chile specimens -> PepperScale peppers (forms) or own rows
# ---------------------------------------------------------------------------
CHILE_FORMS = {  # specimen slug: (PepperScale pepper id, form)
    "aji-amarillo-powder": ("aji-amarillo", "powder"),
    "ancho-powder": ("ancho-pepper", "powder"),
    "bell-pepper-powder": ("bell-pepper", "powder"),
    "cayenne-pepper": ("cayenne-pepper", "powder"),
    "chile-de-arbol-powder": ("chile-de-arbol", "powder"),
    "guajillo-powder": ("guajillo-pepper", "powder"),
    "habanero-powder": ("habanero-pepper", "powder"),
    "jalapeno-powder": ("jalapeno-peppers", "powder"),
    "pasilla-powder": ("pasilla-pepper", "powder"),
}
# No PepperScale spine row: these stay their own capsicum products.
CHILE_PRODUCTS = {"chipotle-powder", "gochugaru", "paprika", "smoked-paprika", "red-pepper-flakes"}
PRODUCT_RELATED = {"chipotle-powder": ["capsicum/morita-pepper", "capsicum/chipotle-meco"]}

KIND_MAP = {"chile": "capsicum", "pepper": "peppercorn"}

# Raw blend text that names a PepperScale pepper with no Spice Lab specimen.
BLEND_NAME_MATCH = [
    (r"kashmiri", "kashmiri-chili"),
    (r"\b(pequin|piquin)\b", "pequin-pepper"),
    (r"scotch bonnet", "scotch-bonnet-pepper"),
    (r"aleppo", "aleppo-pepper"),
]

# Potency rows that are not imported (food safety, shelf life, quality specs).
EXCLUDE_KINDS = {"limit", "nutrient"}
EXCLUDE_MEASURE = re.compile(
    r"(shelf life|storage|half-life|retention|lead\b|arsenic|aflatoxin|ochratoxin|benzo|pah4|"
    r"microplastic|adulter|undeclared|opium|pyrrolizidine|nitrite|nitrate|oxalate|\bph\b|"
    r"moisture|hydrogen sulfide|loss in cooking|loss on boiling|increase from fungal)", re.I)
SHU_UNIT = re.compile(r"SHU|Scoville", re.I)

PEPPERSCALE_SOURCES = {
    "ps-hot-pepper-list": {"title": "PepperScale Hot Pepper List", "publisher": "PepperScale",
                           "url": "https://pepperscale.com/hot-pepper-list/"},
    "ps-editorial": {"title": "PepperScale flavor tags and 0-10 flavor axes (peppers.spine.json)",
                     "publisher": "PepperScale", "url": "https://pepperscale.com/"},
    "ps-capsaicin-code": {"title": "The Capsaicin Code", "publisher": "PepperScale",
                          "url": "https://shop.pepperscale.com/p/the-capsaicin-code"},
    "ps-pairing-derived": {"title": "PepperScale pairing tool, derived suggestions (not from the book)",
                           "publisher": "PepperScale", "url": "https://pepperscale.com/"},
    "ps-sauce-lab": {"title": "PepperScale Hot Sauce Lab, sauce label reviews", "publisher": "PepperScale",
                     "url": "https://pepperscale.com/"},
    "ps-flakes": {"title": "What's A Good Chili Flakes Substitute? (Matt Bray, updated 24 Aug 2026)",
                  "publisher": "PepperScale", "url": "https://pepperscale.com/chili-flakes-substitute/"},
    "ps-how-hot-sriracha": {"title": "How Hot Is Sriracha?", "publisher": "PepperScale",
                            "url": "https://pepperscale.com/how-hot-is-sriracha/"},
    "ps-sauce-ranges": {"title": "PepperScale heat ranges for bottled sauces with no published figure (supplied by Matt Bray, 1 Jan 2027)",
                        "publisher": "PepperScale"},
    "ps-product-ranges": {"title": "PepperScale heat ranges for chile products (supplied by Matt Bray, 1 Jan 2027)",
                          "publisher": "PepperScale"},  # no URL: keeps it a separate source record
}
# Chile products with no spine row that still get a PepperScale headline range.
# Supplied by Matt (PepperScale), 1 Jan 2027. PepperScale is authoritative on heat.
# Bottled sauces (base rows) with a PepperScale heat range.
BASE_SHU = {"sauce/sriracha": (1000, 2500, "ps-how-hot-sriracha"),
            # No published figure; range supplied by Matt Bray, 1 Jan 2027.
            "sauce/thai-sweet-chili-sauce": (500, 2500, "ps-sauce-ranges")}
# Chile products a source calls flavor-neutral: they add heat, not a flavor
# direction, and the bench says so instead of "no notes" (Matt, 1 Jan 2027).
HEAT_ONLY = {"red-pepper-flakes": {
    "quote": "its flavor is rather neutral (like crushed red pepper) compared to other chilies",
    "source": "ps-flakes"}}
PRODUCT_SHU = {"chipotle-powder": (2500, 8000), "paprika": (100, 500), "gochugaru": (1500, 10000),
               "red-pepper-flakes": (15000, 30000), "smoked-paprika": (100, 500)}


# ---------------------------------------------------------------------------
def canon(name):
    """Python port of canon() in spiceography src/lib/lab.ts."""
    s = name.lower()
    for a, b in (("α", "alpha"), ("β", "beta"), ("γ", "gamma"), ("δ", "delta")):
        s = s.replace(a, b)
    s = re.sub(r"[‐-―]", "-", s)
    s = re.sub(r"\s+", " ", s)
    s = re.sub(r"^(alpha|beta|gamma|delta) ", r"\1-", s)
    s = s.replace("eucalyptol", "1,8-cineole")
    s = re.sub(r"^cineole$", "1,8-cineole", s)
    s = re.sub(r"^anethole$", "trans-anethole", s)
    s = re.sub(r"^\(e\)-anethole$", "trans-anethole", s)
    s = re.sub(r"^caryophyllene$", "beta-caryophyllene", s)
    s = re.sub(r"^estragol$", "estragole", s)
    s = re.sub(r"^methyl chavicol$", "estragole", s)
    s = re.sub(r"^gingerols?$", "gingerol", s)
    s = re.sub(r"^\[6\]-gingerol$", "gingerol", s)
    s = re.sub(r"^6-gingerol$", "gingerol", s)
    s = re.sub(r"^shogaols?$", "shogaol", s)
    s = re.sub(r"^\[6\]-shogaol$", "shogaol", s)
    s = re.sub(r"^6-shogaol$", "shogaol", s)
    s = re.sub(r"^capsaicinoids?$", "capsaicin", s)
    return s.strip()


def parse_shu(value, unit):
    """min/max from an SHU value string; qualifiers are kept, not guessed past."""
    v = value.lower()
    nums = [int(x.replace(",", "")) for x in re.findall(r"\d[\d,]*", v)]
    approx = bool(re.search(r"about|around|approx|~", v + " " + (unit or "").lower()))
    if not nums:
        return None, None, approx
    if len(nums) >= 2:  # a stated range wins over any qualifier in the unit
        return min(nums), max(nums), approx
    if re.search(r"\b(under|below|less than|up to|no more than)\b|<", v + " " + (unit or "").lower()):
        return None, max(nums), approx
    if re.search(r"\b(over|above|at least)\b|>|or more", v + " " + (unit or "").lower()):
        return min(nums), None, approx
    return min(nums), max(nums), approx


def frontmatter(path):
    text = open(path, encoding="utf-8").read()
    m = re.match(r"^---\n(.*?)\n---\n", text, re.S)
    return yaml.safe_load(m.group(1)) if m else {}


def license_for(src):
    blob = " ".join(str(src.get(k, "")) for k in ("title", "publisher", "url")).lower()
    if "pepperscale" in blob or "spiceography" in blob:
        return "owned", "Matt's own site; disclose common ownership"
    if "ckbk" in blob:
        return "unknown", "ckbk subscription; terms not confirmed"
    if "prosea" in blob:
        return "cc_by_nc_sa", ("PROSEA texts are CC BY-NC-SA 3.0 Netherlands (prosea.prota4u.org, checked 18 Dec 2026). "
                               "Not for paid use: facts are kept with credit, but no flavor word rests on it and its wording is not carried")
    if "pl@ntuse" in blob or "plantnet" in blob:
        return "cc_unconfirmed", "Pl@ntUse says Creative Commons; version not confirmed"
    if "katzer" in blob:
        return "facts_only", "No license found; facts and short attributed quotes only"
    if re.search(r"mdpi|frontiers|peerj|plos|biomed central|bmc ", blob):
        return "cc_by_typical", "Open-access journal, usually CC BY 4.0; article license not checked"
    if re.search(r"\.gov\b|\.gov/|food and drug administration|usda|\bnih\b|national center for complementary|ecfr", blob):
        return "public_domain_us_gov", "US federal government work"
    return "facts_only", "Assumed all rights reserved; facts only (not checked)"


# Matt asked (2026-12-19) that PepperScale credits name PepperScale only, without his byline.
def ps_title(title, publisher):
    if not title or publisher != "PepperScale":
        return title
    return re.sub(r"\s*\(Matt Bray\)", "", title).replace("(Matt Bray, ", "(")


class Sources:
    def __init__(self):
        self.by_key = {}
        self.used = set()

    def add(self, src, origin):
        url = (src.get("url") or "").strip()
        key = url or (src.get("title", "") + "|" + src.get("publisher", ""))
        if key not in self.by_key:
            sid = "src-" + hashlib.sha1(key.encode()).hexdigest()[:10]
            lic, note = (src["license"], src.get("license_note")) if src.get("license") else license_for(src)
            self.by_key[key] = {
                "id": sid, "title": ps_title(src.get("title"), src.get("publisher")), "publisher": src.get("publisher"),
                "url": url or None, "kind": src.get("kind"), "accessed": str(src.get("accessed")) if src.get("accessed") else None,
                "owned_by_matt": lic == "owned", "license": lic, "license_note": note,
                "found_in": origin,
            }
        rec = self.by_key[key]
        self.used.add(rec["id"])
        return rec["id"]

    def non_commercial(self, sid):
        return any(r["id"] == sid and r["license"] == "cc_by_nc_sa" for r in self.by_key.values())

    def records(self):
        return sorted((r for r in self.by_key.values() if r["id"] in self.used), key=lambda r: r["id"])


def sha256(path):
    return hashlib.sha256(open(path, "rb").read()).hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pepperscale", required=True)
    ap.add_argument("--spiceography", required=True)
    ap.add_argument("--bases", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "sources", "bases"))
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data"))
    a = ap.parse_args()

    PS = os.path.join(a.pepperscale, "pepperscale-tools")
    SP = a.spiceography
    inputs = {
        "pepperscale:peppers.spine.json": os.path.join(PS, "data", "peppers.spine.json"),
        "pepperscale:peppers.json": os.path.join(PS, "data", "peppers.json"),
        "pepperscale:sauce_lab.json": os.path.join(PS, "data", "sauce_lab.json"),
        "pepperscale:build_spine.py": os.path.join(PS, "data", "build_spine.py"),
        "pepperscale:pairing peppers.json": os.path.join(PS, "tools", "pairing", "assets", "peppers.json"),
    }
    sys.path.insert(0, os.path.join(PS, "data"))
    # AXES_OVERRIDES tells hand-set vectors apart from the locked heuristic.
    spine_src = open(inputs["pepperscale:build_spine.py"], encoding="utf-8").read()
    m = re.search(r"^AXES_OVERRIDES = \{(.*?)^\}", spine_src, re.S | re.M)
    hand_set = set(re.findall(r'^\s*"([a-z0-9-]+)":\s*\{', m.group(1), re.M)) if m else set()

    src = Sources()
    warn = []
    out = defaultdict(list)

    spine = json.load(open(inputs["pepperscale:peppers.spine.json"]))
    roster = {p["id"]: p for p in json.load(open(inputs["pepperscale:peppers.json"]))}
    spine_ids = {p["id"] for p in spine}
    ps_src = {k: src.add(v, "pepperscale") for k, v in PEPPERSCALE_SOURCES.items()}
    src.used.clear()  # count only sources that records actually cite

    def use(sid):
        src.used.add(sid)
        return sid

    # ---------------- PepperScale peppers ----------------
    for p in spine:
        iid = f"capsicum/{p['id']}"
        out["ingredients"].append({
            "id": iid, "name": p["name"], "aliases": [], "kind": "capsicum", "is_product": False,
            "genus": "Capsicum", "species": p.get("species"), "family": "Solanaceae",
            "origin": p.get("origin") or None, "ornamental": p.get("ornamental", False),
            "home_site": "pepperscale", "home_slug": p["id"], "profile_url": p.get("profileUrl"),
            "pod_form": roster.get(p["id"], {}).get("form"),
        })
        if p["shuMin"] == p["shuMax"] and p["shuMax"] > 0:
            warn.append(f"{iid}: PepperScale SHU is a single point ({p['shuMin']:,}); stored as is.")
        out["claims"].append({
            "subject": iid, "measure": "shu", "label": "Pungency (Scoville)",
            "min": p["shuMin"], "max": p["shuMax"], "value_text": f"{p['shuMin']:,}–{p['shuMax']:,}", "unit": "SHU",
            "kind": "attributed_range", "scope": "pepper type, PepperScale Hot Pepper List; no per-figure source recorded",
            "source_ids": [use(ps_src["ps-hot-pepper-list"])], "is_headline": True, "pro_eligible": True,
        })
        out["aroma_groups"].append({"subject": iid, "group": p["aromaGroup"],
                                    "group_source": {"code": "book"}.get(p["groupSource"], p["groupSource"])})
        tags = set(p.get("flavorTags", []))
        for t in p.get("flavorTags", []):
            out["flavor_words"].append({
                "subject": iid, "word": t, "layer": "editorial_tag", "quote": None,
                "source_ids": [use(ps_src["ps-editorial"])], "directions": word_directions(t, True),
            })
        score_source = "hand_set" if p["id"] in hand_set else "formula_locked_2026-11-13"
        for axis, val in p["flavorAxes"].items():
            if axis in CLEAN_AXES:
                targets, how = [CLEAN_AXES[axis]], "clean"
            else:  # tangy: split by tags
                s, b = bool(tags & SOUR_TAGS), bool(tags & BRIGHT_TAGS)
                if s or b:
                    targets = (["Sour"] if s else []) + (["Bright"] if b else [])
                    how = "split_by_tags"
                else:
                    targets, how = ["Sour"], "default_no_tag"
            for d in targets:
                out["flavor_scores"].append({
                    "subject": iid, "direction": d, "score": val, "scale": "0-10",
                    "label": "editorial estimate", "pepperscale_axis": axis, "mapping": how,
                    "score_source": score_source, "source_ids": [use(ps_src["ps-editorial"])],
                })

    # ---------------- Spice Lab specimens ----------------
    spec_dir = os.path.join(SP, "data", "lab", "specimens")
    page_cache = {}

    def page_sources(slug):
        if slug not in page_cache:
            p = os.path.join(SP, "content-review", f"{slug}.md")
            page_cache[slug] = {s["id"]: s for s in (frontmatter(p).get("sources") or [])} if os.path.exists(p) else {}
        return page_cache[slug]

    def page_title(slug):
        p = os.path.join(SP, "content-review", f"{slug}.md")
        return frontmatter(p).get("title") or slug

    def resolve(slug, ids, ctx):
        ps = page_sources(slug)
        res = []
        for i in ids:
            if i in ps:
                res.append(src.add(ps[i], f"spiceography:{slug}"))
            elif i == "page":
                # SPICEography's own description on that page (Matt, 1 Jan 2027)
                res.append(src.add({"title": f"SPICEography profile: {page_title(slug)}", "publisher": "SPICEography",
                                    "url": f"https://www.spiceography.com/{slug}/", "kind": "editorial"},
                                   f"spiceography:{slug}"))
            else:
                warn.append(f"{ctx}: source {i} not in content-review/{slug}.md; dropped from row")
        return res

    spec_subject = {}
    for fn in sorted(os.listdir(spec_dir)):
        sp = json.load(open(os.path.join(spec_dir, fn)))
        slug = sp["slug"]
        inputs[f"spiceography:lab/specimens/{fn}"] = os.path.join(spec_dir, fn)
        kind = KIND_MAP.get(sp["kind"], sp["kind"])
        if slug in CHILE_FORMS:
            pid, form = CHILE_FORMS[slug]
            if pid not in spine_ids:
                warn.append(f"{slug}: mapped parent {pid} not in spine; skipped")
                continue
            fid = f"capsicum/{pid}#{form}"
            # SPICEography names some forms after the pepper alone ("Cayenne
            # pepper" is its ground spice), which read as a duplicate of the
            # PepperScale pepper on the bench. Say the form in the name.
            form_name = sp["name"]
            if form.lower() not in form_name.lower():
                base = re.sub(r"\s+peppers?$", "", form_name, flags=re.I)
                form_name = f"{base} {form}"
            out["ingredient_forms"].append({
                "id": fid, "ingredient_id": f"capsicum/{pid}", "form": form, "name": form_name,
                "home_site": "spiceography", "home_slug": slug,
                "profile_url": f"https://www.spiceography.com/{slug}/",
            })
            out["crosswalk"].append({"spiceography": slug, "pepperscale": pid, "form": form})
            subject = fid
        else:
            subject = f"{kind}/{slug}"
            rec = {
                "id": subject, "name": sp["name"], "aliases": [], "kind": kind,
                "is_product": slug in CHILE_PRODUCTS, "genus": None, "species": None,
                "family": sp.get("family"), "origin": None, "ornamental": False,
                "home_site": "spiceography", "home_slug": slug,
                "profile_url": f"https://www.spiceography.com/{slug}/", "pod_form": None,
            }
            if slug in PRODUCT_RELATED:
                rec["related"] = PRODUCT_RELATED[slug]
            out["ingredients"].append(rec)
        spec_subject[slug] = subject
        capsicum = kind == "capsicum"
        for row in sp.get("flavor", []):
            sids = resolve(slug, row["source_ids"], f"{slug} flavor '{row['term']}'")
            # A flavor word may not rest on a non-commercial source (PROSEA).
            ok = [s for s in sids if not src.non_commercial(s)]
            if len(ok) < len(sids):
                if not ok:
                    warn.append(f"{slug} flavor '{row['term']}': only non-commercial sources; held")
                    continue
                warn.append(f"{slug} flavor '{row['term']}': non-commercial source dropped from row")
            out["flavor_words"].append({
                "subject": subject, "word": row["term"].lower().strip(), "layer": "sourced",
                "quote": row["quote"], "source_ids": ok,
                "directions": word_directions(row["term"], capsicum),
            })
        seen = set()
        for c in sp.get("compounds", []):
            cn = canon(c["name"])
            if not cn or cn in seen:
                continue
            seen.add(cn)
            sids = resolve(slug, c["source_ids"], f"{slug} compound {c['name']}")
            # Facts from a non-commercial source stay, credited; the sentence
            # that carries them does not (Matt, 18 Dec 2026).
            nc = any(src.non_commercial(s) for s in sids)
            out["compounds"].append({
                "subject": subject, "compound": cn, "name_as_written": c["name"], "role": c.get("role"),
                "share": c.get("share"), "part": c.get("part"), "descriptor": c.get("descriptor"),
                "quote": None if nc else c["quote"], "source_ids": sids,
                **({"quote_withheld": "non-commercial source; facts only"} if nc else {}),
            })

    # ---------------- Bases (hand-authored, sources/bases/) ----------------
    base_held = []
    if os.path.isdir(a.bases):
        bsrc_path = os.path.join(a.bases, "_sources.yaml")
        inputs["bases:_sources.yaml"] = bsrc_path
        bsrc = yaml.safe_load(open(bsrc_path, encoding="utf-8"))
        known = {i["id"] for i in out["ingredients"]}
        for fn in sorted(os.listdir(a.bases)):
            if not fn.endswith(".yaml") or fn.startswith("_"):
                continue
            inputs[f"bases:{fn}"] = os.path.join(a.bases, fn)
            b = yaml.safe_load(open(os.path.join(a.bases, fn), encoding="utf-8"))
            if b.get("extends"):
                # Adds sourced words to a row that already exists (e.g. a
                # SPICEography specimen); the row itself is not touched.
                target = b["extends"]
                if target not in known:
                    warn.append(f"bases:{fn}: extends unknown id {target}; skipped")
                    continue
                for w in b.get("words") or []:
                    if w["source"] not in bsrc:
                        warn.append(f"bases:{fn}: unknown source {w['source']}; word '{w['word']}' dropped")
                        continue
                    out["flavor_words"].append({
                        "subject": target, "word": w["word"].lower().strip(), "layer": "sourced",
                        "quote": w["quote"], "source_ids": [src.add(bsrc[w["source"]], f"bases:{fn}")],
                        "directions": word_directions(w["word"], False), "added_by": "ember-and-herb",
                    })
                for h in b.get("held") or []:
                    base_held.append({"subject": target, **h})
                continue
            if b["id"] in known:
                warn.append(f"base {b['id']}: id already in the library; skipped")
                continue
            slug = b.get("spiceography_slug")
            out["ingredients"].append({
                "id": b["id"], "name": b["name"], "aliases": b.get("aliases") or [], "kind": b["kind"],
                "is_product": False, "genus": None, "species": None, "family": None, "origin": None,
                "ornamental": False, "home_site": "ember-and-herb", "home_slug": fn[:-5],
                "profile_url": f"https://www.spiceography.com/{slug}/" if slug else None, "pod_form": None,
                "is_base": True, "neutral": bool(b.get("neutral")),
                "hot_sauce_lab_id": b.get("hot_sauce_lab_id"),
            })
            for w in b.get("words") or []:
                if w["source"] not in bsrc:
                    warn.append(f"base {b['id']}: unknown source {w['source']}; word '{w['word']}' dropped")
                    continue
                out["flavor_words"].append({
                    "subject": b["id"], "word": w["word"].lower().strip(), "layer": "sourced",
                    "quote": w["quote"], "source_ids": [src.add(bsrc[w["source"]], f"bases:{fn}")],
                    "directions": word_directions(w["word"], False),
                })
            for h in b.get("held") or []:
                base_held.append({"subject": b["id"], **h})

    # ---------------- Potency claims ----------------
    pot_dir = os.path.join(SP, "data", "potency")
    skipped = Counter()
    unresolved_pot = []
    for fn in sorted(os.listdir(pot_dir)):
        d = json.load(open(os.path.join(pot_dir, fn)))
        slug = d["slug"]
        subject = spec_subject.get(slug)
        if not subject:
            unresolved_pot.append(slug)
            continue
        inputs[f"spiceography:potency/{fn}"] = os.path.join(pot_dir, fn)
        for r in d["rows"]:
            if r["kind"] in EXCLUDE_KINDS:
                skipped[f"kind:{r['kind']}"] += 1
                continue
            if EXCLUDE_MEASURE.search(r["measure"]):
                skipped["safety/shelf-life/quality measure"] += 1
                continue
            # SHU only when the value itself is in SHU (not a % "stated as" SHU)
            is_shu = bool(re.match(r"\s*SHU", r["unit"] or ""))
            mn = mx = None
            approx = None
            if is_shu:
                mn, mx, approx = parse_shu(r["value"], r["unit"])
            out["claims"].append({
                "subject": subject, "measure": "shu" if is_shu else "other", "label": r["measure"],
                "min": mn, "max": mx, "value_text": r["value"], "unit": r["unit"],
                "kind": r["kind"].replace("-", "_"), "scope": r["scope"],
                "source_ids": resolve(slug, r["source_ids"], f"{slug} potency {r['measure']}"),
                "approximate": approx, "is_headline": False, "note": r.get("note"), "pro_eligible": True,
            })

    # PepperScale ranges for chile products without a spine row
    for slug, (mn, mx) in PRODUCT_SHU.items():
        iid = f"capsicum/{slug}"
        if not any(i["id"] == iid for i in out["ingredients"]):
            warn.append(f"{iid}: PRODUCT_SHU has a range but no such ingredient")
            continue
        out["claims"].append({
            "subject": iid, "measure": "shu", "label": "Pungency (Scoville)",
            "min": mn, "max": mx, "value_text": f"{mn:,}–{mx:,}", "unit": "SHU",
            "kind": "attributed_range", "scope": "chile product, PepperScale range supplied by Matt Bray (1 Jan 2027)",
            "source_ids": [use(ps_src["ps-product-ranges"])], "is_headline": True, "pro_eligible": True,
        })

    for iid, (mn, mx, sid) in BASE_SHU.items():
        if not any(i["id"] == iid for i in out["ingredients"]):
            warn.append(f"{iid}: BASE_SHU has a range but no such ingredient")
            continue
        out["claims"].append({
            "subject": iid, "measure": "shu", "label": "Pungency (Scoville)",
            "min": mn, "max": mx, "value_text": f"{mn:,}–{mx:,}", "unit": "SHU",
            "kind": "attributed_range", "scope": "bottled sauce, PepperScale range",
            "source_ids": [use(ps_src[sid])], "is_headline": True, "pro_eligible": True,
        })

    # Headline check: capsicum products with SHU claims but no PepperScale row
    for ing in out["ingredients"]:
        if ing["kind"] == "capsicum" and ing["home_site"] == "spiceography" and ing["id"].split("/", 1)[1] not in PRODUCT_SHU:
            n = sum(1 for c in out["claims"] if c["subject"] == ing["id"] and c["measure"] == "shu")
            warn.append(f"{ing['id']}: no PepperScale range; bench shows {'sources differ' if n >= 2 else 'the sourced figure' if n else 'no heat figure'} ({n} sourced SHU claims).")

    # ---------------- Blends ----------------
    blend_dir = os.path.join(SP, "data", "lab", "blends")
    excluded_versions, amount_versions = [], 0
    for fn in sorted(os.listdir(blend_dir)):
        b = json.load(open(os.path.join(blend_dir, fn)))
        inputs[f"spiceography:lab/blends/{fn}"] = os.path.join(blend_dir, fn)
        slug = b["slug"]
        ps = page_sources(slug)
        versions = []
        for v in b["versions"]:
            vsrc = [ps.get(i) for i in v["source_ids"]]
            via_ckbk = any(s and "ckbk" in (str(s.get("url", "")) + str(s.get("publisher", "")) + str(s.get("title", ""))).lower() for s in vsrc)
            has_amounts = any(c.get("amount") for c in v["components"])
            if via_ckbk and has_amounts:
                excluded_versions.append(f"{slug}: {v['label']}")
                continue
            comps = []
            for c in v["components"]:
                ing_id, how = None, None
                if c.get("specimen") and c["specimen"] in spec_subject:
                    ing_id, how = spec_subject[c["specimen"]], "specimen"
                elif c.get("specimen"):
                    warn.append(f"{slug}: component specimen '{c['specimen']}' has no specimen file")
                else:
                    for rx, pid in BLEND_NAME_MATCH:
                        if re.search(rx, c["ingredient"], re.I) and pid in spine_ids:
                            ing_id, how = f"capsicum/{pid}", "name_match"
                            break
                comps.append({"ingredient_id": ing_id, "link": how, "raw": c["ingredient"], "amount": c.get("amount")})
            if has_amounts and not v.get("house"):
                amount_versions += 1
            pro, why = True, None
            house = bool(v.get("house"))
            if house:
                pass  # SPICEography's own proportions: Matt's content, so Pro-eligible.
            elif has_amounts:
                pro, why = False, "Exact amounts from a named source: free tier with credit and link, not in Pro (Matt, 15 Dec 2026)"
            elif via_ckbk:
                pro, why = False, "Came through ckbk; terms not confirmed (component list only, no amounts)"
            versions.append({
                "label": v["label"], "house": house, "source_ids": resolve(slug, v["source_ids"], f"blend {slug} '{v['label']}'"),
                "has_amounts": has_amounts, "via_ckbk": via_ckbk, "tier": "free" if not pro else "free_and_pro",
                "pro_eligible": pro, "pro_block_reason": why, "note": v.get("note"), "components": comps,
            })
        out["formulas"].append({
            "id": f"blend/{slug}", "name": b["name"], "type": "classic_blend", "region": b.get("region"),
            "home_site": "spiceography", "profile_url": f"https://www.spiceography.com/{slug}/", "versions": versions,
        })

    # ---------------- Hot Sauce Lab ----------------
    sl = json.load(open(inputs["pepperscale:sauce_lab.json"]))
    for s in sl["sauces"]:
        comps = []
        for pid in s["peppers"]:
            if pid not in spine_ids:
                warn.append(f"sauce {s['slug']}: pepper {pid} not in spine")
            comps.append({"ingredient_id": f"capsicum/{pid}" if pid in spine_ids else None,
                          "link": "pepperscale_id", "raw": pid, "amount": None})
        out["formulas"].append({
            "id": f"sauce/{s['slug']}", "name": s["name"], "type": "commercial_sauce", "region": None,
            "home_site": "pepperscale", "profile_url": None, "styles": s.get("styles", []),
            "versions": [{"label": "Label review", "source_ids": [use(ps_src["ps-sauce-lab"])], "has_amounts": False,
                          "via_ckbk": False, "tier": "free_and_pro", "pro_eligible": True, "pro_block_reason": None,
                          "note": None, "components": comps}],
        })

    # ---------------- Pairings ----------------
    pt = json.load(open(inputs["pepperscale:pairing peppers.json"]))
    by_url = {p["profileUrl"]: p["id"] for p in spine if p.get("profileUrl")}
    for pp in pt["peppers"]:
        pid = by_url.get(pp.get("profileUrl") or "")
        how = "profile_url" if pid else None
        if not pid:  # several book peppers have blank profileUrl values
            for cand in (pp["id"], f"{pp['id']}-pepper", f"{pp['id']}-chili"):
                if cand in spine_ids:
                    pid, how = cand, "id_match"
                    break
        ing = f"capsicum/{pid}" if pid else None
        if not pid and f"capsicum/{pp['id']}" in {i["id"] for i in out["ingredients"]}:
            ing, how = f"capsicum/{pp['id']}", "product_id_match"
        if not ing:
            warn.append(f"pairing pepper '{pp['id']}' has no spine match by profile URL; its pairings are kept with ingredient_id null")
        for pr in pp.get("pairings", []):
            derived = pr.get("source") != "book"
            out["pairings"].append({
                "ingredient_id": ing, "link": how, "pairing_tool_id": pp["id"],
                "partner": pr["partner"], "category": pr["category"], "type": pr["type"], "hook": pr.get("hook"),
                "source": pr.get("source"),
                "source_ids": [use(ps_src["ps-pairing-derived" if derived else "ps-capsaicin-code"])],
                "pro_eligible": not derived,
                "pro_block_reason": "Derived pairing: its hook needs a source before it goes behind the paywall" if derived else None,
            })

    # ---------------- Flavor profiles (bench read model) ----------------
    words_by, scores_by, comp_by = defaultdict(list), defaultdict(list), defaultdict(list)
    for w in out["flavor_words"]:
        words_by[w["subject"]].append(w)
    for s in out["flavor_scores"]:
        scores_by[s["subject"]].append(s)
    for c in out["compounds"]:
        comp_by[c["subject"]].append(c)
    subjects = [i["id"] for i in out["ingredients"]] + [f["id"] for f in out["ingredient_forms"]]
    neutral_ids = {i["id"]: True for i in out["ingredients"] if i.get("neutral")}
    heat_only = {f"capsicum/{k}": {"quote": v["quote"], "source_ids": [use(ps_src[v["source"]])]}
                 for k, v in HEAT_ONLY.items()}
    for subj in subjects:
        sourced = {w["word"] for w in words_by[subj] if w["layer"] == "sourced"}
        tagged = {w["word"] for w in words_by[subj] if w["layer"] == "editorial_tag"}
        cap = subj.startswith("capsicum/")
        def counts(ws, pungent_bonus=False):
            c = Counter()
            for t in ws:
                for d in word_directions(t, cap):
                    c[d] += 1
            if pungent_bonus:
                c["Pungent"] += 1
            return {d: min(3, c.get(d, 0)) for d in DIRECTIONS}
        bonus = (not cap) and any(c["role"] == "pungent" for c in comp_by[subj])
        sc = {}
        for s in scores_by[subj]:
            sc[s["direction"]] = max(sc.get(s["direction"], 0), s["score"])
        heat = next((c for c in out["claims"] if c["subject"] == subj and c["is_headline"]), None)
        shu = [c for c in out["claims"] if c["subject"] == subj and c["measure"] == "shu" and not c["is_headline"]]
        ssrc = {s["score_source"] for s in scores_by[subj]}
        # Capsicum with no PepperScale range: show the sourced figures side by side (Matt, 15 Dec 2026)
        if heat:
            heat_display = "headline"
        elif subj.startswith("capsicum/") and "#" not in subj:
            heat_display = "sources_differ" if len(shu) >= 2 else ("single_source" if shu else "no_sourced_figure")
        else:
            heat_display = None
        out["flavor_profiles"].append({
            "subject": subj,
            "sourced_word_counts": counts(sourced, bonus) if sourced else None,
            "editorial_tag_counts": counts(tagged) if tagged else None,
            "editorial_scores": {d: sc.get(d, 0) for d in DIRECTIONS} if sc else None,
            "editorial_scores_label": "editorial estimate" if sc else None,
            "editorial_scores_source": ssrc.pop() if len(ssrc) == 1 else None,
            "heat_shu": {"min": heat["min"], "max": heat["max"], "source": "PepperScale"} if heat else None,
            "heat_display": heat_display,
            "heat_claims": [{"min": c["min"], "max": c["max"], "value_text": c["value_text"], "unit": c["unit"],
                             "kind": c["kind"], "scope": c["scope"], "source_ids": c["source_ids"]}
                            for c in shu] if heat_display in ("sources_differ", "single_source") else None,
            "empty_state": None if (sourced or tagged or sc or subj in heat_only) else "No sourced flavor notes yet",
            "heat_only": heat_only.get(subj),
            "neutral": neutral_ids.get(subj, False),
        })

    # ---------------- Write ----------------
    os.makedirs(a.out, exist_ok=True)
    out["sources"] = src.records()
    out["directions"] = {
        "directions": DIRECTIONS, "heat": "Separate scale, from SHU claims only; never counted in Pungent.",
        "word_dictionary": [{"pattern": rx, "directions": d} for rx, d in TERM_DIRECTIONS],
        "heat_words_pungent_only_for_non_capsicum": HEAT_WORDS,
        "pepperscale_axis_crosswalk": {
            **{k: v for k, v in CLEAN_AXES.items()},
            "tangy": "Sour if tagged tart/tangy; Bright if tagged citrusy/bright; both if both; Sour if neither",
        },
        "heat_bands": sl["heatBands"], "sauce_styles": sl["styles"],
    }
    for name, data in out.items():
        with open(os.path.join(a.out, f"{name}.json"), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=1)
            f.write("\n")

    manifest = {
        "built": datetime.date.today().isoformat(),
        "inputs": {k: sha256(v) for k, v in sorted(inputs.items())},
        "counts": {k: len(v) for k, v in out.items() if isinstance(v, list)},
    }
    json.dump(manifest, open(os.path.join(a.out, "manifest.json"), "w"), indent=1)
    report = {
        "warnings": warn, "excluded_ckbk_versions": excluded_versions, "amount_versions_kept_free": amount_versions,
        "potency_rows_skipped": dict(skipped), "potency_files_without_ingredient": unresolved_pot,
        "axes_hand_set": sorted(hand_set & {p["id"] for p in spine}),
        "base_words_held_for_review": base_held,
    }
    json.dump(report, open(os.path.join(a.out, "build-log.json"), "w"), indent=1, ensure_ascii=False)
    print(json.dumps(manifest["counts"], indent=1))
    print(f"warnings: {len(warn)}  ckbk excluded: {len(excluded_versions)}  amount versions kept free: {amount_versions}")


if __name__ == "__main__":
    main()
