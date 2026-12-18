# Flavor bench (prototype)

The first version of the Flavor Architect bench (the app was called Ember and Herb until December 2026). Pick what you're making (hot sauce, rub, paste, blend, finishing oil), add ingredients with parts, and read heat and flavor as you go.

It runs on Cloudflare Workers as static assets. All the maths happens in the browser; nothing is sent anywhere. Builds save to the browser's local storage, and "Copy link" puts the whole build in the URL.

## Run it

```sh
cd app
npm install
npm run data      # rebuild public/data/bench.json from ../data (after build/build.py)
npm run dev       # http://localhost:8787
npm run deploy    # needs `npx wrangler login` to a Cloudflare account first
```

## What it reads

`scripts/build_bench_data.py` turns the merged dataset in `../data` into one slim file, `public/data/bench.json` (about 300 KB, smaller gzipped). It keeps the dataset's rules:

- **Heat** comes from SHU only. Each pepper uses PepperScale's range. A powder (e.g. ancho powder) has no headline of its own, so it uses its parent pepper's PepperScale range and says so; its other published figures are shown beside it.
- **Chile products with no PepperScale row** (chipotle powder, gochugaru, paprika, smoked paprika, red pepper flakes) are left out of the heat estimate, with a note naming the figures that differ.
- **Two flavor layers, never added together.** "Sourced flavor notes" is the share of the mix (by parts) whose reviewed SPICEography page names a flavor in that direction. It says whether a note is there, not how strong. "Pepper scores" is PepperScale's 0-10 scores weighted by each pepper's share. The bench shows no "editorial estimate" label on them (Matt, 17 Dec 2026); the dataset still carries the label. The tooltip says whether a score is hand-set or from the locked formula.
- **Ingredients with no flavor data** are counted in the coverage line ("40% has no flavor data yet") instead of being guessed.
- **Classic blends:** ckbk versions are left out. Versions with a named source's amounts load with credit and a link. Spoon amounts become teaspoons used as parts by volume. Amounts counted in pieces ("4 whole cloves") are flagged for the user to set.

## How the heat estimate works

Estimated SHU = sum of (each pepper's share of the parts × its SHU range), giving a low and a high figure, rounded to two significant figures. This is plain dilution. It assumes parts by weight, and PepperScale's ranges don't record a fresh or dried basis, so the bench calls it a rough estimate. Ingredients outside the library ("other ingredients" such as vinegar) count as no heat. Non-capsicum bite (black pepper, ginger) shows under Pungent, never as heat.

## How the pairing read works

The "Does it pair?" card uses the pairing system from *The Capsaicin Code*: congruence, contrast and synergy. It is free in the prototype. It reads three kinds of evidence and never scores or guesses:

- **PepperScale's pepper pairings** (`data/pairings.json`, from the PepperScale pairing tool). "From the book" marks the ones drawn from the book's field guide; the rest are the tool's own suggestions. When PepperScale's partner name differs from the library's (lime → lime juice, tomato → tomato paste, vinegar → the vinegars, red onion → onion, sesame → sesame seeds), the card says "PepperScale lists this pairing for tomato". Typed-in ingredients match by name (mango, honey, crema).
- **Shared key aroma compounds**: two ingredients whose sourced profiles both name the same compound as dominant or characteristic. That is the book's definition of congruence. Minor and major compounds are not counted.
- **The book's two contrast workhorses**: an acid or oil base in a mix with heat is shown as contrast, labelled as a general rule, not a listed pairing.

The verdict is about evidence, not taste: "Well supported" means every flavor ingredient connects to another and at least one link is a listed pairing or shared compound; "Partly supported" counts how many connect; "No pairing evidence yet" says that missing data isn't a clash. Salt and neutral bases aren't expected to connect. Typed-in ingredients the pairing data doesn't know (water) are listed as not read.

The **flavor chord** places each pepper by its aroma group: bass (Group C), heart (A or B), spark (D). Groups marked * are PepperScale drafts not yet checked against the book. Chipotle powder takes the pairing tool's "chipotle" entry (its pairings and Group C), since PepperScale has no plain chipotle row.

## What it doesn't do

- No food-safety, shelf-life, pH or canning guidance. The footer points users to a process authority.
- No Free/Pro split yet. That is a product decision still to make.
- No accounts or server-side saving.
