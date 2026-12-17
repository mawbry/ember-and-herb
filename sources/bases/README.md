# Bases

Hand-authored rows for the non-pepper, non-spice building blocks of a sauce,
rub or paste: vinegars, citrus juice, oils, pastes, aromatics and sweeteners.
`build/build.py` reads every `*.yaml` here as a third input next to PepperScale
and SPICEography.

Rules (Matt, 17 Dec 2026):

- Sourced words only. Every word has a short verbatim quote and a source in
  `_sources.yaml`, and maps to the 14 directions through the same dictionary
  as every other ingredient. No 0-10 scores, no SHU.
- Sources must allow paid use: owned, CC BY, US public domain, or facts only
  (one short attributed quote). FooDB, FlavorDB2 and Open Food Facts are out.
- No pH, acidity, shelf-life, preserving, canning or other safety notes.
  `build/validate.py` fails if any base file mentions them.
- `neutral: true` only when a source calls the item neutral. The bench then
  says it dilutes the mix and adds no flavor direction.
- `held:` lists candidate notes that are not used yet, with the reason.
- Ids follow `kind/slug`. `hot_sauce_lab_id` links the row to PepperScale's
  Hot Sauce Lab block of the same name; `spiceography_slug` links to the
  SPICEography page, if there is one.
