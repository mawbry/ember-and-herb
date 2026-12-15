#!/usr/bin/env python3
"""Checks the built dataset in data/ against the schema rules. Exit 1 on any failure."""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = os.path.join(HERE, "data")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build import DIRECTIONS, EXCLUDE_MEASURE  # noqa: E402


def load(n):
    return json.load(open(os.path.join(D, f"{n}.json"), encoding="utf-8"))


fails = []


def check(ok, msg):
    if not ok:
        fails.append(msg)


ing = {i["id"]: i for i in load("ingredients")}
forms = {f["id"]: f for f in load("ingredient_forms")}
subjects = set(ing) | set(forms)
src = {s["id"] for s in load("sources")}

check(len(ing) == len({i["id"] for i in load("ingredients")}), "duplicate ingredient ids")
for f in forms.values():
    check(f["ingredient_id"] in ing, f"form {f['id']} parent missing")

for name in ("claims", "flavor_words", "flavor_scores", "compounds", "aroma_groups", "flavor_profiles"):
    for r in load(name):
        check(r["subject"] in subjects, f"{name}: unknown subject {r['subject']}")
        for s in r.get("source_ids", []):
            check(s in src, f"{name}: unknown source {s} on {r['subject']}")
        if "source_ids" in r:
            check(len(r["source_ids"]) > 0, f"{name}: row with no source on {r['subject']}")

# Heat: exactly one headline SHU per PepperScale pepper, from PepperScale
claims = load("claims")
for i in ing.values():
    if i["kind"] == "capsicum" and i["home_site"] == "pepperscale":
        h = [c for c in claims if c["subject"] == i["id"] and c["is_headline"]]
        check(len(h) == 1, f"{i['id']}: {len(h)} headline SHU claims")
for c in claims:
    check(not EXCLUDE_MEASURE.search(c["label"]), f"excluded measure imported: {c['label']}")
    check(c["kind"] not in ("limit", "nutrient"), f"limit/nutrient imported: {c['label']}")
    if c["is_headline"]:
        check(c["subject"].startswith("capsicum/") and "#" not in c["subject"], f"headline on non-pepper {c['subject']}")

# Flavor layers
for w in load("flavor_words"):
    check(set(w["directions"]) <= set(DIRECTIONS), f"bad direction on {w['subject']} {w['word']}")
    if w["layer"] == "sourced":
        check(bool(w["quote"]) and w["word"] in w["quote"].lower(), f"sourced word without matching quote: {w['subject']} {w['word']}")
    if w["subject"].startswith("capsicum/") and re.search(r"(\bhot\b|heat|fiery|burn)", w["word"]):
        check("Pungent" not in w["directions"], f"capsicum heat word counted as Pungent: {w['subject']} {w['word']}")
for s in load("flavor_scores"):
    check(s["direction"] in DIRECTIONS and 0 <= s["score"] <= 10, f"bad score {s}")
    check(s["label"] == "editorial estimate", f"score not labelled editorial estimate: {s['subject']}")
for s in load("flavor_scores"):
    check(s["score_source"] in ("hand_set", "formula_locked_2026-11-13"), f"unknown score_source {s['score_source']}")
for p in load("flavor_profiles"):
    if p["subject"].startswith("capsicum/") and "#" not in p["subject"]:
        check(p["heat_display"] is not None, f"capsicum without heat_display: {p['subject']}")
        check((p["heat_display"] == "headline") == bool(p["heat_shu"]), f"heat_display mismatch on {p['subject']}")
    has = p["sourced_word_counts"] or p["editorial_tag_counts"] or p["editorial_scores"]
    check(bool(has) != bool(p["empty_state"]), f"empty_state wrong on {p['subject']}")

# Rights gates
amount_versions = 0
for f in load("formulas"):
    for v in f["versions"]:
        check(not (v["via_ckbk"] and v["has_amounts"]), f"ckbk version with amounts kept: {f['id']} {v['label']}")
        if v["has_amounts"]:
            amount_versions += 1
            check(v["pro_eligible"] is False and v["tier"] == "free", f"amount version in Pro: {f['id']} {v['label']}")
        for s in v["source_ids"]:
            check(s in src, f"formula {f['id']}: unknown source {s}")
        for c in v["components"]:
            check(c["ingredient_id"] is None or c["ingredient_id"] in subjects, f"formula {f['id']}: unknown component {c['ingredient_id']}")
check(amount_versions == 64, f"expected 64 amount versions kept free, found {amount_versions}")
for p in load("pairings"):
    if p["source"] != "book":
        check(p["pro_eligible"] is False, f"derived pairing marked Pro: {p['partner']}")

if fails:
    print(f"{len(fails)} check(s) failed:")
    for f in fails[:50]:
        print(" -", f)
    sys.exit(1)
print("All checks passed.")
