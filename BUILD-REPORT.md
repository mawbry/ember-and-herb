# Merged dataset: build report (15 Dec 2026)

Built from `mawbry/pepperscale-code` (GitHub copy, last commit 14 Dec 2026 "Catch up") and `mawbry/spiceography` (main, after the cumin/cinnamon/cloves/cardamom flavor fill).
If the PepperScale folder on Matt's Mac has changes that aren't pushed, they are not in this build. Rebuild after pushing.

## What's in it

| Table | Rows |
|---|---|
| Ingredients | 350 (179 PepperScale peppers, 171 Spice Lab specimens) |
| Forms of a pepper | 9 (the Spice Lab chile powders that match a PepperScale pepper) |
| Claims | 725 (179 headline SHU from PepperScale, 29 other SHU figures, 517 compound and oil measurements) |
| Flavor words | 754 (360 sourced from reviewed SPICEography pages, 394 PepperScale editorial tags) |
| Flavor scores | 1,433 (PepperScale 0-10 axes, labelled "editorial estimate") |
| Compounds | 566 |
| Formulas | 158 (56 classic blends with 194 versions, 102 commercial sauces) |
| Pairings | 521 |
| Sources | 490 |

`build/validate.py` passes. It checks that every row's subject and source exist, that each PepperScale pepper has exactly one headline SHU, that no safety or shelf-life row was imported, that sourced words match their quotes, that all scores carry the editorial-estimate label, and that the rights gates below hold.

## Decisions applied

- **SHU:** PepperScale's range is the headline for each of its 179 peppers. The 29 other SHU figures stay on file as claims, with their kind (measurement or attributed range), scope and source. They sit on the form they describe (for example, cayenne's measured cultivars sit on `capsicum/cayenne-pepper#powder`). Nothing is averaged.
- **15 directions plus Heat** (Rich added 18 Dec 2026 for creamy, rich, milky and buttery words): Heat is read from the headline SHU only. Capsicum heat words ("hot", "heat", "fiery", "burn") are never counted in Pungent, and a chile's capsaicin never adds to Pungent.
- **Two layers:** sourced words and PepperScale's 0-10 scores are separate tables, and `flavor_profiles.json` keeps them in separate fields.
- **Forms:** the 9 matched chile powders are children of their pepper. Their own words and SHU figures stay on the form, never on the fresh or dried pod.
- **Editorial estimates:** every score row carries `label: "editorial estimate"`. Its `score_source` tells the two kinds apart: `hand_set` (71 peppers in `AXES_OVERRIDES`) or `formula_locked_2026-11-13` (108 peppers from the locked formula). Matt approved this split on 15 Dec 2026.
- **Empty state:** 68 subjects have no flavor words. They get `empty_state: "No sourced flavor notes yet"` and no gauge. That includes alligator pepper and grains of paradise, whose only evidence is a named pungent compound. 39 of the 68 are herbs, spices or seeds.
- **Blend amounts:** the 64 versions with a named source's exact amounts are `tier: "free"`, `pro_eligible: false`. That count includes PepperScale's own 6 and a few public-domain ones, as decided.
- **ckbk:** the 5 ckbk versions with amounts are dropped (advieh ×3, bouquet garni, tandoori masala).
- **No safety or shelf-life data:** potency rows that are limits (307), nutrients (224), or about contaminants, moisture, pH, storage or shelf life (52) are not imported.

## Mapping rules (approved by Matt, 15 Dec 2026)

1. **Word dictionary.** I adapted the Spice Lab dictionary: fruit words move to Fruity, citrus stays in Bright, umami/savory/meaty/brothy move to Savory, Herbal is renamed Green. I also fixed one bug: the Spice Lab pattern `must` matched "mustard" and counted it as Earthy. Now only "musty" counts. On a chile, "peppery" maps to nothing because it can't be told apart from heat.
2. **PepperScale "tangy".** It goes to Sour if the pepper is tagged tart or tangy, to Bright if it's tagged citrusy or bright, and to both if both apply. Otherwise it goes to Sour (139 of 180 nonzero cases, mostly the group baseline). "fresh" maps to Green.
3. **Five chile products with no PepperScale row** (chipotle powder, gochugaru, paprika, smoked paprika, red pepper flakes) are their own capsicum ingredients with **no headline SHU**. Their profiles set `heat_display` to `sources_differ` and list the sourced figures in `heat_claims` (chipotle powder 2, gochugaru 3, paprika 2). Red pepper flakes and smoked paprika have no sourced SHU figure, so they show `no_sourced_figure`. Matt may add PepperScale rows for them later, and those would become the headline. **Update, 1 Jan 2027:** Matt supplied PepperScale ranges for all five: chipotle powder 2,500–8,000 SHU, paprika 100–500, smoked paprika 100–500, gochugaru 1,500–10,000 and red pepper flakes 15,000–30,000. They're in `PRODUCT_SHU` in `build/build.py` and are now each product's headline heat.
4. **Blend components:** 11 raw components that name Kashmiri, pequin, Scotch bonnet or Aleppo are linked to the PepperScale pepper by name (`link: "name_match"`). 297 components remain unlinked, as in the Spice Lab.

## Things to know

- **Single-point SHU in the spine:** Aleppo (10,000), Apollo (3,000,000), Dragon's Breath (2,480,000) and Pepper X (2,693,000) store min equal to max. Aleppo was flagged in the audit. Kept as is.
- **Pairings:** 426 of 521 are "derived" and marked not Pro-eligible until their hooks have a source. 14 chipotle pairings have no ingredient, because PepperScale has no plain chipotle row.
- **3 ckbk component lists without amounts** (two dukkah versions and one ras el hanout, via the Oxford Companion) are kept but marked not Pro-eligible until ckbk's terms are known.
- **License classes in `sources.json` are pattern-based:** owned, CC BY typical (article not checked), CC unconfirmed (Pl@ntUse), facts only, US government, unknown (ckbk). 363 sources fall to "facts only (assumed, not checked)". That suits facts and short attributed quotes, but it is not a per-source license review.
- **Not imported:** 99 SPICEography potency files belong to blend and regional pages, not specimens. PepperScale grow data, popularity data and the hand-copied tool lists are also left out. The audit lists 9 places where the tool lists drift from the spine. Those still need fixing in PepperScale.

## Bases pilot (17 Dec 2026)

Matt chose a pilot of 8 hand-authored bases in `sources/bases/`: distilled white vinegar, apple cider vinegar, lime juice, extra-virgin olive oil, neutral oil (canola or vegetable), tomato paste, onion and cane sugar. They add 8 ingredients, 19 sourced flavor words and 12 sources. Nothing from PepperScale or SPICEography changed.

- **Sourced words only.** No 0-10 scores and no SHU. Validation fails on any base score or claim, on a base source outside the paid-use license classes, and on any mention of pH, acidity, shelf life, canning or safety in a base file.
- **Neutral oil** is marked `neutral`, because the Canola Council and SPICEography both call it neutral. The bench shows it as "adds no flavor direction" instead of "no data yet".
- **Held for Matt:** tomato paste's Savory note (the only source is about fresh tomatoes) and lime juice's Bright note (no source says so in words).
- **Unreviewed owned pages:** five words come from SPICEography pages that haven't been through the content review (white vinegar, apple cider vinegar, extra-virgin olive oil, vegetable oil, cane sugar). Cane sugar's only note comes from one of them.
- **Licenses:** the tomato paste article is CC BY 4.0, checked on the page. The lime PROSEA entry has the same unconfirmed Pl@ntUse license as the Spice Lab. The rest are facts only, with one short quote each.

## Full base list (17 Dec 2026)

Matt approved three things after the pilot. Tomato paste gets Savory from the fresh-tomato umami source. Unreviewed SPICEography pages count as owned sources. The other 30 bases follow the same rules. That brings the total to 38 bases and 22 more sources.

- **Category sources:** rice, sherry and cane vinegar get Sour only from Harvard's general vinegar description. Crushed tomatoes share tomato paste's two sources.
- **Empty state:** shallot, carrot and orange have no source that names their flavor for the item in general, so they show "No sourced flavor notes yet". Each base file's `held:` list says what was found.
- **Neutral:** water (USGS) and refined peanut oil (SPICEography) join neutral oil.
- **Narrow sources:** a few notes cover only part of the item. Blueberry's words come from UF's aromatic lines. Peach's note is about its smell. Molasses' Sweet note is about light molasses and its Bitter note is about blackstrap. Each base file's `note` says so.

## PROSEA removed as a flavor source (18 Dec 2026)

PROSEA texts on Pl@ntUse are CC BY-NC-SA 3.0 Netherlands (stated on prosea.prota4u.org), so they can't back the paid app. Matt chose to re-source or hold the flavor words and keep the compound and figure facts with credit.

- **License class.** `build.py` now marks every PROSEA source `cc_by_nc_sa`. Other Pl@ntUse pages stay `cc_unconfirmed`.
- **Flavor words.** SPICEography removed all 41 Spice Lab words that cited PROSEA (spiceography branch `claude/project-thread-2dblkw`). 7 came back from Gernot Katzer's Spice Pages, and Katzer's same sentences added 7 new words. 34 are held, listed in SPICEography's `data/lab/EXCLUDED.md`. Mexican oregano now has no sourced words. The build also holds any future word whose only source is non-commercial.
- **Compounds.** The 129 compound rows that cite PROSEA keep the compound, role, share, part and credit, but `quote` is empty and `quote_withheld` says why.
- **Figures.** The 130 claims that cite PROSEA are unchanged. They carry no quoted text, only values, scope and credit.
- **Validation** fails if any flavor word cites a `cc_by_nc_sa` source, or if a compound row citing one carries a quote.
- **Lime juice** still cites PROSEA on `main`. PR 9 removes it. Rebuild after PR 9 merges.
