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
- **14 directions plus Heat:** Heat is read from the headline SHU only. Capsicum heat words ("hot", "heat", "fiery", "burn") are never counted in Pungent, and a chile's capsaicin never adds to Pungent.
- **Two layers:** sourced words and PepperScale's 0-10 scores are separate tables, and `flavor_profiles.json` keeps them in separate fields.
- **Forms:** the 9 matched chile powders are children of their pepper. Their own words and SHU figures stay on the form, never on the fresh or dried pod.
- **Editorial estimates:** every score row carries `label: "editorial estimate"` and a `score_source` of `reviewed` or `heuristic_locked_2026-11-13`.
- **Empty state:** 68 subjects have no flavor words. They get `empty_state: "No sourced flavor notes yet"` and no gauge. That includes alligator pepper and grains of paradise, whose only evidence is a named pungent compound. 39 of the 68 are herbs, spices or seeds.
- **Blend amounts:** the 64 versions with a named source's exact amounts are `tier: "free"`, `pro_eligible: false`. That count includes PepperScale's own 6 and a few public-domain ones, as decided.
- **ckbk:** the 5 ckbk versions with amounts are dropped (advieh ×3, bouquet garni, tandoori masala).
- **No safety or shelf-life data:** potency rows that are limits (307), nutrients (224), or about contaminants, moisture, pH, storage or shelf life (52) are not imported.

## Mapping rules I chose (please check)

These follow the audit, but the details are my calls:

1. **Word dictionary.** I adapted the Spice Lab dictionary: fruit words move to Fruity, citrus stays in Bright, umami/savory/meaty/brothy move to Savory, Herbal is renamed Green. I also fixed one bug: the Spice Lab pattern `must` matched "mustard" and counted it as Earthy. Now only "musty" counts. On a chile, "peppery" maps to nothing because it can't be told apart from heat.
2. **PepperScale "tangy".** It goes to Sour if the pepper is tagged tart or tangy, to Bright if it's tagged citrusy or bright, and to both if both apply. Otherwise it goes to Sour (139 of 180 nonzero cases, mostly the group baseline). "fresh" maps to Green.
3. **Five chile products with no PepperScale row** (chipotle powder, gochugaru, paprika, smoked paprika, red pepper flakes) are their own capsicum ingredients with **no headline SHU**. Their sourced figures are on file (gochugaru has three that disagree: under 1,000, 1,500–10,000 and 4,000–8,000). The bench needs a rule for these: show "sources differ", or have PepperScale add rows.
4. **Blend components:** 11 raw components that name Kashmiri, pequin, Scotch bonnet or Aleppo are linked to the PepperScale pepper by name (`link: "name_match"`). 297 components remain unlinked, as in the Spice Lab.

## Things to know

- **Hand-set vs heuristic scores:** `AXES_OVERRIDES` in `build_spine.py` holds 71 peppers, which the spine applies before the locked heuristic. So I count 71 as `reviewed` and 108 as `heuristic_locked`. The audit said about 7 hand-set and 172 heuristic. Either way all are labelled editorial estimates, but the audit figure may need a correction.
- **Single-point SHU in the spine:** Aleppo (10,000), Apollo (3,000,000), Dragon's Breath (2,480,000) and Pepper X (2,693,000) store min equal to max. Aleppo was flagged in the audit. Kept as is.
- **Pairings:** 426 of 521 are "derived" and marked not Pro-eligible until their hooks have a source. 14 chipotle pairings have no ingredient, because PepperScale has no plain chipotle row.
- **3 ckbk component lists without amounts** (two dukkah versions and one ras el hanout, via the Oxford Companion) are kept but marked not Pro-eligible until ckbk's terms are known.
- **License classes in `sources.json` are pattern-based:** owned, CC BY typical (article not checked), CC unconfirmed (Pl@ntUse), facts only, US government, unknown (ckbk). 363 sources fall to "facts only (assumed, not checked)". That suits facts and short attributed quotes, but it is not a per-source license review.
- **Not imported:** 99 SPICEography potency files belong to blend and regional pages, not specimens. PepperScale grow data, popularity data and the hand-copied tool lists are also left out. The audit lists 9 places where the tool lists drift from the spine. Those still need fixing in PepperScale.
