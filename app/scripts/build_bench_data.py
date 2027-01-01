#!/usr/bin/env python3
"""Builds app/public/data/bench.json, the slim read model the bench loads.

Reads only the merged dataset in data/. Run after build/build.py:

    python3 app/scripts/build_bench_data.py

Rules carried over from the dataset (see BUILD-REPORT.md):
- Heat comes from SHU only. A pepper's headline is PepperScale's range.
  A form (e.g. ancho powder) has no headline of its own, so the bench uses
  its parent pepper's PepperScale range, labelled as such, per the rule that
  conflicting SHU defaults to PepperScale. The form's own sourced figures
  ride along for display.
- Chile products with no PepperScale row (sources differ / no sourced figure)
  carry no heat number; the bench leaves them out of the heat estimate and says so.
- Sourced words and editorial scores stay in separate fields.
- Blend versions via ckbk are left out. Versions with a named source's exact
  amounts carry their credit and link.
"""
import json
import os
import re
import sys
from fractions import Fraction

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA = os.path.join(ROOT, "data")
OUT = os.path.join(ROOT, "app", "public", "data", "bench.json")


def load(name):
    with open(os.path.join(DATA, f"{name}.json"), encoding="utf-8") as fh:
        return json.load(fh)


def nonzero(d):
    return {k: v for k, v in (d or {}).items() if v}


# --- amount parsing -------------------------------------------------------
# Volume units are converted to teaspoons so a version's parts keep their
# ratios. Anything we can't read is left as None and shown with its original
# text, never guessed.
VOLUME_TSP = {
    "tsp": 1, "teaspoon": 1, "teaspoons": 1,
    "tbsp": 3, "tablespoon": 3, "tablespoons": 3,
    "cup": 48, "cups": 48,
}
WEIGHT_G = {"g": 1, "gram": 1, "grams": 1, "oz": 28.35}
PART_UNITS = {"part", "parts", "%"}
UNICODE_FRAC = {"½": "1/2", "¼": "1/4", "¾": "3/4", "⅓": "1/3", "⅔": "2/3", "⅛": "1/8"}
NUM = r"(\d+\s+\d+/\d+|\d+/\d+|\d+(?:\.\d+)?)"


def parse_amount(text):
    """Return (quantity, basis) where basis is 'volume', 'weight' or 'parts'."""
    if not text:
        return None, None
    t = text.strip().lower()
    for k, v in UNICODE_FRAC.items():
        t = t.replace(k, " " + v)
    m = re.match(NUM + r"\s*(%|[a-z]+)?", t.strip())
    if not m:
        return None, None
    q = sum(Fraction(p) for p in m.group(1).split())
    unit = (m.group(2) or "").strip()
    if unit in VOLUME_TSP:
        return float(q * Fraction(VOLUME_TSP[unit]).limit_denominator()), "volume"
    if unit in WEIGHT_G:
        return float(q) * WEIGHT_G[unit], "weight"
    if unit in PART_UNITS:
        return float(q), "parts"
    return None, None


# --- pairing read ---------------------------------------------------------
# The bench's "Does it pair?" card uses The Capsaicin Code's three pairing
# types (congruence, contrast, synergy) and reads three kinds of evidence:
#   1. PepperScale's pepper pairings (data/pairings.json), book or derived.
#   2. Shared key aroma compounds (data/compounds.json, roles "dominant" or
#      "characteristic" only), which is the book's own definition of congruence.
#   3. The book's two contrast workhorses, acid and fat, applied by the bench
#      to library bases of kind "acid", "oil" or "fat" when the mix has heat.
# It also reads each pepper's aroma group (A-D) for the book's flavor chord.
KEY_ROLES = {"dominant", "characteristic"}

# The pairing tool's "chipotle" entry has no PepperScale spine row, so the
# dataset leaves its pairings unattached. Chipotle powder is ground chipotle,
# so the bench attaches them there, and takes the tool's Group C for it.
CHIPOTLE_ID = "capsicum/chipotle-powder"

# Partner names that differ from the library's names. Each is shown to the
# user as "listed for <partner>", so a near match never passes as exact.
PARTNER_SYNONYMS = {
    "vinegar": ["acid/distilled-vinegar", "acid/cider-vinegar", "other/vinegar-powder"],
    "lime": ["acid/lime-juice"],
    "roasted tomato": ["vegetable/tomato"],
    "green tomato": ["vegetable/tomato"],
    "coconut": ["fat/coconut-milk"],
    "mexican chocolate": ["chocolate/dark-chocolate"],
    "red pepper": ["vegetable/roasted-red-pepper"],
    "peanut": ["paste/peanut-butter"],
    "roasted peanut": ["paste/peanut-butter"],
    "beer": ["spirit/dark-beer"],
    "pickled onion": ["allium/red-onion", "allium/onion"],
    "pickled red onion": ["allium/red-onion"],
    "aged rum": ["spirit/rum"],
    "citru": ["fruit/orange", "acid/lemon-juice", "acid/lime-juice"],
    "pickling brine": ["liquid/pickle-brine"],
    "lemon": ["acid/lemon-juice", "fruit/lemon-zest"],
    "lemon zest": ["fruit/lemon-zest"],
    "sesame oil": ["oil/toasted-sesame-oil"],
    "tamarind": ["paste/tamarind-paste"],
    "worcestershire": ["sauce/worcestershire-sauce"],
    "mustard": ["paste/yellow-mustard", "spice/mustard-powder", "seed/brown-mustard-seeds"],
    "lime leaf": ["herb/kaffir-lime-leaves"],
    "lime crema": ["fat/crema"],
    "nixtamalized corn": ["vegetable/corn"],
    "dark sugar": ["sweetener/brown-sugar"],
    "nut butter": ["paste/peanut-butter", "nut/almond"],
    "flaky salt": ["salt/maldon-sea-salt", "salt/sea-salt"],
    "green bell pepper": ["capsicum/bell-pepper"],
    "red onion": ["allium/onion"],
    "sesame": ["seed/sesame-seeds", "seed/black-sesame-seeds"],
    "sesame seed": ["seed/sesame-seeds", "seed/black-sesame-seeds"],
    "salt": ["salt/table-salt", "salt/sea-salt", "salt/kosher-salt"],
}


def name_key(s):
    s = re.sub(r"[^a-z0-9 ]", " ", s.lower().replace("ñ", "n").replace("í", "i").replace("á", "a"))
    s = " ".join(s.split())
    return s[:-1] if s.endswith("s") and not s.endswith("ss") else s


def build_pairing_block(rows, by_id):
    pairings = load("pairings")
    compounds = load("compounds")
    groups = {g["subject"]: g for g in load("aroma_groups")}

    # Library lookup: name, aliases, and pepper names without "pepper".
    lookup = {}
    for r in rows:
        if r.get("parent"):
            continue  # forms resolve through their parent at runtime
        keys = {r["name"], *(r.get("aliases") or [])}
        if r["kind"] == "capsicum":
            keys |= {re.sub(r"\s+peppers?$", "", r["name"], flags=re.I)}
        for k in keys:
            lookup.setdefault(name_key(k), set()).add(r["id"])

    def match(partner):
        k = name_key(partner)
        if k in lookup:
            return sorted(lookup[k]), True
        ids = [i for i in PARTNER_SYNONYMS.get(k, []) if i in by_id]
        return ids, False

    by_pepper = {}
    for p in pairings:
        pid = p["ingredient_id"] or (CHIPOTLE_ID if p["pairing_tool_id"] == "chipotle" else None)
        if not pid or pid not in by_id:
            continue
        ids, exact = match(p["partner"])
        entry = {"p": p["partner"], "k": name_key(p["partner"]), "t": p["type"],
                 "c": p["category"], "h": p["hook"], "s": p["source"]}
        if ids:
            entry["ids"] = ids
            if not exact:
                entry["near"] = True
        by_pepper.setdefault(pid, []).append(entry)

    # Key aroma compounds per ingredient (sourced).
    for c in compounds:
        if c["role"] in KEY_ROLES and c["subject"] in by_id:
            by_id[c["subject"]].setdefault("keyCompounds", set()).add(c["compound"])
    for r in rows:
        if "keyCompounds" in r:
            r["keyCompounds"] = sorted(r["keyCompounds"])

    # Aroma groups for the flavor chord.
    for r in rows:
        g = groups.get(r["id"])
        if g:
            r["group"] = g["group"]
            r["groupSource"] = g["group_source"]
    if CHIPOTLE_ID in by_id and "group" not in by_id[CHIPOTLE_ID]:
        by_id[CHIPOTLE_ID]["group"] = "C"
        by_id[CHIPOTLE_ID]["groupSource"] = "pairing_tool"

    # Partner categories, so a typed-in "lime" or "crema" can be read as acid or fat.
    partner_cats = {}
    for p in pairings:
        partner_cats.setdefault(name_key(p["partner"]), p["category"])

    return {"pairings": by_pepper, "partnerCategories": partner_cats}


def main():
    directions = load("directions")
    ingredients = load("ingredients")
    forms = load("ingredient_forms")
    profiles = {p["subject"]: p for p in load("flavor_profiles")}
    sources = {s["id"]: s for s in load("sources")}
    words = load("flavor_words")
    formulas = load("formulas")

    # Which sourced words put an ingredient in each direction (for the tooltip).
    sourced_words = {}
    for w in words:
        if w["layer"] == "sourced":
            for d in w["directions"]:
                sourced_words.setdefault(w["subject"], {}).setdefault(d, set()).add(w["word"])

    rows = []
    by_id = {}

    def heat_claim_rows(p):
        out = []
        for c in p.get("heat_claims") or []:
            out.append({"text": c["value_text"], "scope": c["scope"]})
        return out

    def add_row(iid, name, kind, site, url, parent=None, aliases=()):
        p = profiles.get(iid, {})
        row = {
            "id": iid,
            "name": name,
            "kind": kind,
            "site": site,
            "url": url,
        }
        if aliases:
            row["aliases"] = list(aliases)
        if p.get("heat_shu"):
            row["shu"] = [p["heat_shu"]["min"], p["heat_shu"]["max"]]
            row["heat"] = "headline"
        elif p.get("heat_display") in ("sources_differ", "no_sourced_figure"):
            row["heat"] = p["heat_display"]
            row["heatClaims"] = heat_claim_rows(p)
        sw = nonzero(p.get("sourced_word_counts"))
        if sw:
            row["words"] = sw
            row["wordsByDir"] = {d: sorted(ws) for d, ws in sourced_words.get(iid, {}).items()}
        es = nonzero(p.get("editorial_scores"))
        if es:
            row["scores"] = es
            src = p.get("editorial_scores_source") or ""
            row["scoreSource"] = "hand_set" if src == "hand_set" else "formula_locked"
        if p.get("empty_state"):
            row["empty"] = p["empty_state"]
        if p.get("neutral"):
            row["neutral"] = True
        if p.get("heat_only"):
            ho = p["heat_only"]
            srec = sources.get(ho["source_ids"][0]) if ho["source_ids"] else None
            row["heatOnly"] = {"quote": ho["quote"], "url": srec.get("url") if srec else None,
                               "publisher": srec.get("publisher") if srec else None}
        if site == "ember-and-herb":
            # Bases are authored here, so the bench credits their word sources directly.
            seen, cred = set(), []
            for w in words:
                if w["subject"] == iid and w["layer"] == "sourced":
                    for sid in w["source_ids"]:
                        if sid not in seen and sid in sources:
                            seen.add(sid)
                            cred.append({"publisher": sources[sid]["publisher"], "url": sources[sid]["url"]})
            row["credit"] = cred
        if parent:
            row["parent"] = parent
        rows.append(row)
        by_id[iid] = row

    for i in ingredients:
        add_row(i["id"], i["name"], i["kind"], i["home_site"], i["profile_url"],
                aliases=i.get("aliases") or ())

    # Forms: heat falls back to the parent's PepperScale headline.
    shu_claims = {}
    for c in load("claims"):
        if c["measure"] == "shu" and "#" in c["subject"]:
            shu_claims.setdefault(c["subject"], []).append(
                {"text": c["value_text"], "scope": c["scope"]})
    for f in forms:
        parent = by_id[f["ingredient_id"]]
        add_row(f["id"], f["name"], "capsicum", f["home_site"], f["profile_url"],
                parent=f["ingredient_id"])
        row = by_id[f["id"]]
        if parent.get("shu"):
            row["shu"] = parent["shu"]
            row["heat"] = "parent_headline"
        if f["id"] in shu_claims:
            row["heatClaims"] = shu_claims[f["id"]]

    # --- formulas ---------------------------------------------------------
    blends, sauces = [], []
    for f in formulas:
        if f["type"] == "commercial_sauce":
            comps = sorted({c["ingredient_id"] for v in f["versions"] for c in v["components"]
                            if c["ingredient_id"]})
            if comps:
                sauces.append({"id": f["id"], "name": f["name"], "styles": f.get("styles") or [],
                               "ingredients": comps})
            continue
        versions = []
        for v in f["versions"]:
            if v["via_ckbk"]:
                continue
            comps, bases = [], set()
            for c in v["components"]:
                q, basis = parse_amount(c["amount"]) if v["has_amounts"] else (None, None)
                if basis:
                    bases.add(basis)
                comps.append({"id": c["ingredient_id"], "raw": c["raw"],
                              "amount": c["amount"], "q": q, "basis": basis})
            src = [sources[s] for s in v["source_ids"] if s in sources]
            credit = [{"title": s.get("title"), "publisher": s.get("publisher"), "url": s.get("url")}
                      for s in src]
            if v.get("house"):
                # SPICEography's own proportions; the page's sources only back the ingredient list.
                credit = [{"title": "Basic version", "publisher": "SPICEography", "url": f.get("profile_url")}]
            versions.append({
                "label": v["label"],
                "house": bool(v.get("house")),
                "hasAmounts": v["has_amounts"],
                "mixedBasis": len(bases) > 1,
                "note": v.get("note"),
                "credit": credit,
                "components": comps,
            })
        if versions:
            blends.append({"id": f["id"], "name": f["name"], "region": f.get("region"),
                           "url": f.get("profile_url"), "versions": versions})

    pairing_block = build_pairing_block(rows, by_id)
    # Editorial pairings from Matt's own sites (build/spiceography_pairings.py).
    editorial = {}
    ep = os.path.join(DATA, "editorial_pairings.json")
    if os.path.exists(ep):
        ids = {r["id"] for r in rows}
        for e in load("editorial_pairings"):
            if e["a"] in ids and e["b"] in ids:
                editorial[f"{e['a']}|{e['b']}"] = [{"q": l["quote"], "u": l["url"], "s": e["source"]} for l in e["lines"]]
    pairing_block["editorial"] = editorial
    # PepperScale's own recipe cards (build/pepperscale_recipes.py): who is used with whom.
    recipes = []
    if os.path.exists(os.path.join(DATA, "recipes.json")):
        ids = {r["id"] for r in rows}
        for rc in load("recipes"):
            keep = [i for i in rc["ids"] if i in ids]
            if len(keep) >= 2:
                recipes.append({"n": rc["name"], "u": rc["url"], "i": keep})
    pairing_block["recipes"] = recipes

    out = {
        "datasetBuilt": load("manifest").get("built"),
        "directions": directions["directions"],
        "heatBands": directions["heat_bands"],
        "sauceStyles": directions["sauce_styles"],
        "ingredients": sorted(rows, key=lambda r: r["name"].lower()),
        "blends": sorted(blends, key=lambda b: b["name"].lower()),
        "sauces": sorted(sauces, key=lambda s: s["name"].lower()),
        **pairing_block,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(",", ":"))
    print(f"wrote {OUT}: {len(rows)} ingredients, {len(blends)} blends, {len(sauces)} sauces, "
          f"{os.path.getsize(OUT) // 1024} KB")


if __name__ == "__main__":
    sys.exit(main())
