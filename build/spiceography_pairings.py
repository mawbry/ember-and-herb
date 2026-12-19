#!/usr/bin/env python3
"""Pull "X pairs well with Y" lines from SPICEography's own pages.

SPICEography is Matt's site, so its pairing lines are owned editorial content.
This reads the Markdown in the spiceography repo's content/ folder, finds
sentences that say one ingredient pairs, goes or works well with another, and
keeps the pairs where both sides are bench ingredients. Each pair keeps the
sentence (as the reason shown on the bench) and the page it came from.

Run after app/scripts/build_bench_data.py, since the ingredient lookup comes
from app/public/data/bench.json, then rerun the bench build so it picks up
data/editorial_pairings.json:

    python3 build/spiceography_pairings.py --spiceography /path/to/spiceography
"""
import argparse
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERB = re.compile(r"\b(pairs?|paired|goes|go|works?|blends?|combines?)\s+(especially\s+|particularly\s+|very\s+|really\s+|so\s+)?(well|nicely|beautifully|perfectly|wonderfully)\s+with\b"
                  r"|\bpairs?\s+with\b|\bcomplements?\b", re.I)
NEGATION = re.compile(r"\b(not|never|avoid|clash|clashes|overpower)\b|n['’]t\b", re.I)
LINK = re.compile(r"\[([^\]]+)\]\(([^)]+)\)")


def slug_of(url):
    m = re.match(r"https?://(?:www\.)?(spiceography|pepperscale)\.com/([^/?#]+)", url or "")
    return (m.group(1), m.group(2).lower()) if m else None


def plain(s):
    s = LINK.sub(r"\1", s)
    s = re.sub(r"[*_`#>]", "", s)
    s = re.sub(r"^\s*[-+]\s*", "", s)
    return re.sub(r"\s+", " ", s).strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--spiceography", required=True)
    args = ap.parse_args()
    bench = json.load(open(os.path.join(ROOT, "app", "public", "data", "bench.json")))
    rows = [r for r in bench["ingredients"] if r.get("kind") != "salt" and not r.get("neutral")]

    by_slug, names = {}, {}
    for r in rows:
        s = slug_of(r.get("url"))
        if s:
            by_slug.setdefault(s, r["id"])
        for n in [r["name"], *(r.get("aliases") or [])]:
            k = n.lower().strip()
            if len(k) >= 3:
                names.setdefault(k, r["id"])
    # Longest names first so "smoked paprika" wins over "paprika".
    name_re = re.compile(r"\b(" + "|".join(re.escape(k) for k in sorted(names, key=len, reverse=True)) + r")(?:e?s)?\b", re.I)

    def mentions(text, raw):
        """Bench ingredients named in a stretch of text, in order, by link or by name."""
        found = []
        for m in LINK.finditer(raw):
            s = slug_of(m.group(2))
            if s and s in by_slug:
                found.append((raw.find(m.group(0)), by_slug[s]))
        for m in name_re.finditer(text):
            # "mint notes", "sugar content", "walnut oil": a descriptor, not the ingredient.
            if re.match(r"(-like|\s+(notes?|content|flavou?rs?|aromas?|oil|extract|-?like|undertones?))\b", text[m.end():], re.I):
                continue
            found.append((m.start(), names[m.group(1).lower()]))
        out = []
        for _, i in sorted(found):
            if i not in out:
                out.append(i)
        return out

    posts = json.load(open(os.path.join(args.spiceography, "data", "posts.json")))
    pairs = {}
    for p in posts:
        # Substitute and comparison pages talk about swapping, not pairing.
        if p.get("archetype") in ("substitute", "comparison"):
            continue
        path = os.path.join(args.spiceography, "content", p["slug"] + ".md")
        if not os.path.exists(path):
            continue
        url = f"https://www.spiceography.com/{p['slug']}/"
        subject = by_slug.get(("spiceography", p["slug"].lower()))
        section = ""
        for line in open(path, encoding="utf-8"):
            if line.startswith("<!--") or not line.strip():
                continue
            if line.startswith("#"):
                section = line.lower()
                continue
            for raw in re.split(r"(?<=[.!?])\s+(?=[A-Z*\[])", line.strip()):
                text = plain(raw)
                v = VERB.search(text)
                found = []
                if v and not NEGATION.search(text):
                    before = mentions(text[:v.start()], "")
                    # Partners: only the clause right after the verb ("pairs well with X and Y in stews").
                    tail = text[v.end():]
                    stop = re.search(r"[;:(]|\b(in|when|which|but|because|for|to|that|while|if|as|so)\b", tail)
                    tail = tail[:stop.start()] if stop else tail
                    after = mentions(tail[:90], "")
                    anchors = before[-1:] or ([subject] if subject else [])
                    found = [(a, b) for a in anchors for b in after if a != b]
                elif "pair" in section and subject and raw.lstrip().startswith(("-", "*")):
                    lead = re.match(r"\s*[-*]\s*\*\*(.+?)\*\*", raw)
                    if lead:
                        found = [(subject, b) for b in mentions(plain(lead.group(1)), lead.group(1)) if b != subject]
                quote = re.sub(r"^[A-Z][\w '’-]{1,30}:\s+", "", text)  # drop a list item's "Sage:" lead
                if quote.startswith("|"):
                    quote = f"Listed among the pairings on SPICEography's {p['slug'].replace('-', ' ')} page."
                for a, b in found:
                    k = "|".join(sorted([a, b]))
                    pairs.setdefault(k, [])
                    if not any(x["url"] == url for x in pairs[k]):
                        pairs[k].append({"quote": quote[:1].upper() + quote[1:], "url": url})

    out = [{"a": k.split("|")[0], "b": k.split("|")[1], "source": "spiceography", "lines": v}
           for k, v in sorted(pairs.items())]
    dest = os.path.join(ROOT, "data", "editorial_pairings.json")
    json.dump(out, open(dest, "w"), indent=1, ensure_ascii=False)
    print(f"{len(out)} pairs from {len({l['url'] for o in out for l in o['lines']})} pages -> {dest}")


if __name__ == "__main__":
    main()
