#!/usr/bin/env python3
"""Which bench ingredients PepperScale's own recipes use together.

Reads the recipe cards from pepperscale.com's WordPress REST API (WP Recipe
Maker), matches each card ingredient to a bench ingredient by name, and writes
data/recipes.json: one row per published recipe with its name, URL and the
bench ingredient ids it uses. The bench treats two ingredients in the same
recipe as "used together". PepperScale is Matt's site, so the data is his.

Run after app/scripts/build_bench_data.py (the name lookup comes from
app/public/data/bench.json), then rerun the bench build:

    python3 build/pepperscale_recipes.py            # fetches from pepperscale.com
    python3 build/pepperscale_recipes.py --raw DIR  # reuses saved API pages
"""
import argparse
import glob
import json
import os
import re
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
API = "https://pepperscale.com/wp-json/wp/v2/wprm_recipe?per_page=100&page={}"

# Card names the library's names and aliases don't catch. Each is a judgment
# call; whole lemons and limes follow the pairing tool's lime -> lime juice rule.
SYNONYMS = {
    "bay leaves": "herb/bay-leaves", "bay leaf": "herb/bay-leaves",
    "sesame oil": "oil/toasted-sesame-oil",
    "ground coriander": "seed/coriander", "coriander seeds": "seed/coriander", "coriander powder": "seed/coriander",
    "crushed red pepper": "capsicum/red-pepper-flakes", "crushed red pepper flakes": "capsicum/red-pepper-flakes",
    "lime": "acid/lime-juice", "limes": "acid/lime-juice",
    "lemon": "acid/lemon-juice", "lemons": "acid/lemon-juice",
    "ground fenugreek": "seed/fenugreek",
    "white pepper": "peppercorn/white-peppercorns", "ground white pepper": "peppercorn/white-peppercorns",
    "cherry tomatoes": "vegetable/tomato", "red cherry tomatoes": "vegetable/tomato",
}
# A matched name followed by one of these is a different product ("celery salt", "tabasco sauce").
PRODUCT_TAIL = re.compile(r"^\s*(salt|sauce|seasoning|ketchup|mayo|mayonnaise|chips|juice)\b")
KEEP_SAUCES = {"sauce/soy-sauce", "sauce/fish-sauce", "vegetable/tomato", "fruit/pineapple", "fruit/orange"}


def fetch(raw_dir):
    os.makedirs(raw_dir, exist_ok=True)
    for page in range(1, 50):
        try:
            body = urllib.request.urlopen(API.format(page), timeout=60).read()
        except urllib.error.HTTPError:
            break
        data = json.loads(body)
        if not data:
            break
        open(os.path.join(raw_dir, f"p{page}.json"), "wb").write(body)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--raw", help="folder of saved API pages; fetched into it when empty")
    args = ap.parse_args()
    raw = args.raw or "/tmp/pepperscale-recipes"
    if not glob.glob(os.path.join(raw, "p*.json")):
        fetch(raw)

    bench = json.load(open(os.path.join(ROOT, "app", "public", "data", "bench.json")))
    names = {}
    for r in bench["ingredients"]:
        if r.get("kind") == "salt" or r.get("neutral"):
            continue
        keys = [r["name"], *(r.get("aliases") or [])]
        if r["kind"] == "capsicum" and r["name"].lower().endswith(" pepper"):
            keys.append(r["name"][:-7])
        for k in keys:
            k = k.lower().strip()
            if len(k) >= 3 and k != "cherry":
                names.setdefault(k, r["id"])
    name_re = re.compile(r"\b(" + "|".join(re.escape(k) for k in sorted(names, key=len, reverse=True)) + r")(?:e?s)?\b")

    def match(card_name):
        n = re.sub(r"\(.*?\)", "", card_name.lower()).replace("’", "'").strip(" ,")
        if n in SYNONYMS:
            return SYNONYMS[n]
        m = name_re.search(n)
        if not m:
            return None
        iid = names[m.group(1)]
        if PRODUCT_TAIL.match(n[m.end():]) and iid not in KEEP_SAUCES:
            return None
        return iid

    out = []
    for f in sorted(glob.glob(os.path.join(raw, "p*.json"))):
        for x in json.load(open(f)):
            url = x.get("link") or ""
            if x.get("status") != "publish" or "pepperscale.com/" not in url or "post_type=" in url:
                continue
            ids = []
            for g in x["recipe"].get("ingredients") or []:
                for i in g.get("ingredients") or []:
                    iid = match(i.get("name") or "")
                    if iid and iid not in ids:
                        ids.append(iid)
            if len(ids) >= 2:
                out.append({"name": x["recipe"]["name"], "url": url, "ids": ids})
    out.sort(key=lambda r: r["name"].lower())
    dest = os.path.join(ROOT, "data", "recipes.json")
    json.dump(out, open(dest, "w"), indent=1, ensure_ascii=False)
    print(f"{len(out)} recipes with two or more bench ingredients -> {dest}")


if __name__ == "__main__":
    main()
