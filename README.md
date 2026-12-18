# Flavor Architect

Flavor-design web app (formerly Ember and Herb; the repo keeps its old name) for hot sauces, rubs, pastes, blends and finishing oils.
This repo holds the **merged flavor dataset**, the script that builds it, and the **flavor bench prototype** in `app/` (see `app/README.md`).

## Build

The dataset is built from two read-only checkouts:

```sh
pip install pyyaml
python3 build/build.py --pepperscale /path/to/pepperscale-code --spiceography /path/to/spiceography
python3 build/validate.py
```

`data/manifest.json` records a SHA-256 of every input file, so a rebuild shows exactly what changed upstream.
PepperScale is authoritative on peppers; SPICEography (Spice Lab) supplies herbs, spices, aroma compounds, sourced flavor words and classic blends.

## Files in `data/`

| File | What it holds |
|---|---|
| `ingredients.json` | One row per ingredient. Ids are `kind/home-slug` (`capsicum/ancho-pepper`, `seed/cumin`), so neither site's URLs change |
| `ingredient_forms.json` | Forms as children of a pepper (`capsicum/ancho-pepper#powder` is SPICEography's ancho powder) |
| `crosswalk.json` | The 9 SPICEography chile powders matched to PepperScale peppers |
| `claims.json` | Sourced figures: SHU and compound/oil measurements, each with kind, scope and source. One `is_headline` SHU per PepperScale pepper |
| `flavor_words.json` | **Evidence layer.** Sourced words (with the page's quote) and PepperScale's editorial tags, each mapped to directions |
| `flavor_scores.json` | **Score layer.** PepperScale's 0-10 axes mapped to the 15 directions, labelled "editorial estimate" |
| `flavor_profiles.json` | Read model for the bench: word counts per direction, editorial scores and their source, heat (headline, or "sources differ" with the figures), or an empty state |
| `compounds.json` | Aroma and pungency compounds (canonical spelling) with share, part, quote and source |
| `aroma_groups.json` | PepperScale groups A-D with their source (book, reviewed, draft) |
| `formulas.json` | Classic blends (Spice Lab) and commercial sauces (Hot Sauce Lab), with Pro eligibility per version |
| `pairings.json` | PepperScale pairing tool, with Pro eligibility (derived pairings are not eligible) |
| `sources.json` | Every cited source once, with a license class |
| `directions.json` | The 15 directions (Rich added 18 Dec 2026), the word dictionary, the axis crosswalk, heat bands and sauce styles |
| `build-log.json` | Warnings and exclusions from the last build |

See `BUILD-REPORT.md` for the rules applied and what still needs a decision.
