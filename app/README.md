# Flavor bench (prototype)

The first version of the Flavor Architect bench (the app was called Ember and Herb until December 2026). Pick what you're making (hot sauce, rub, paste, blend, finishing oil), add ingredients with parts, and read heat and flavor as you go.

The site has two pages: a home page at `/` (`public/index.html` + `public/home.css`) that explains the app and lays out Free and Pro, and the bench itself at `/bench/` (`public/bench/index.html`). Old share links of the form `/#b=...` are forwarded from the home page to `/bench/#b=...`, so links made before the move still open their build.

It runs on Cloudflare Workers as static assets, live at https://flavorarchitect.com (the Worker is still named `ember-and-herb-bench`; its workers.dev address keeps working). www.flavorarchitect.com, flavorarchitect.net and flavorarchitect.app redirect to it with Redirect Rules on their Cloudflare zones. All the maths happens in the browser; nothing is sent anywhere. Builds save to the browser's local storage, and "Copy link" puts the whole build in the URL.

## Run it

```sh
cd app
npm install
echo 'PRO_EMAILS="you@example.com"' > .dev.vars   # optional: be Pro locally
npm run data      # rebuild public/data/bench.json from ../data (after build/build.py)
npm run dev       # http://localhost:8787 (local D1; sign-in emails are written to .wrangler/tmp/email instead of sent)
npm run deploy    # needs `npx wrangler login` to a Cloudflare account first
```

## What it reads

`scripts/build_bench_data.py` turns the merged dataset in `../data` into one slim file, `public/data/bench.json` (about 300 KB, smaller gzipped). It keeps the dataset's rules:

- **Heat** comes from SHU only. Each pepper uses PepperScale's range. A powder (e.g. ancho powder) has no headline of its own, so it uses its parent pepper's PepperScale range and says so; its other published figures are shown beside it.
- **Chile products with no PepperScale row** (gochugaru, smoked paprika, red pepper flakes) are left out of the heat estimate, with a note naming the figures that differ. Chipotle powder (2,500–8,000 SHU) and paprika (100–500 SHU) use PepperScale ranges Matt supplied on 1 Jan 2027 (`PRODUCT_SHU` in `build/build.py`).
- **Two flavor layers, never added together.** "Sourced flavor notes" is the share of the mix (by parts) whose reviewed SPICEography page names a flavor in that direction. It says whether a note is there, not how strong. "Pepper scores" is PepperScale's 0-10 scores weighted by each pepper's share. The bench shows no "editorial estimate" label on them (Matt, 17 Dec 2026); the dataset still carries the label. The tooltip says whether a score is hand-set or from the locked formula.
- **Ingredients with no flavor data** are counted in the coverage line ("40% has no flavor data yet") instead of being guessed.
- **Classic blends:** ckbk versions are left out. Versions with a named source's amounts load with credit and a link. Spoon amounts become teaspoons used as parts by volume. Amounts counted in pieces ("4 whole cloves") are flagged for the user to set.

## How the heat estimate works

Estimated SHU = sum of (each pepper's share of the parts × its SHU range), giving a low and a high figure, rounded to two significant figures. This is plain dilution. It assumes parts by weight, and PepperScale's ranges don't record a fresh or dried basis, so the bench calls it a rough estimate. Ingredients outside the library ("other ingredients" such as vinegar) count as no heat. Non-capsicum bite (black pepper, ginger) shows under Pungent, never as heat.

## How the pairing read works

The "Does it pair?" card stays top-level: it lists pairs that go together, one plain line each, and never scores or guesses. It works for any mix, with or without a pepper. It is free in the prototype and works without the book; *The Capsaicin Code* appears only as an optional "go deeper" link. Each pair shows one reason, picked in this order (PepperScale's pepper pairings first, flavor notes in common last):

- **PepperScale's pepper pairings** (`data/pairings.json`, from the PepperScale pairing tool). The line is the tool's own one-line note. When PepperScale's partner name differs from the library's (lime → lime juice, tomato → tomato paste, vinegar → the vinegars, red onion → onion, sesame → sesame seeds), hovering the row says so. Typed-in ingredients match by name (mango, honey, crema).
- **SPICEography's pairing lines** (`data/editorial_pairings.json`, from `build/spiceography_pairings.py`): sentences on SPICEography's own profile, uses and cooking-with pages that say one ingredient pairs, goes or works well with another. The bench shows the sentence and links the page. Substitute and comparison pages and negative lines are skipped.
- **Classic blends**: two ingredients that appear in the same version of a classic blend on the bench ("Used together in baharat, curry powder and 17 more classic blends"). Ingredients only count as together when one version lists both. Salt and neutral bases are left out.
- **PepperScale's recipes** (`data/recipes.json`, from `build/pepperscale_recipes.py`, which reads the recipe cards through pepperscale.com's WordPress API): two ingredients on the same card are "used together". The row leads with the recipe with the shortest ingredient list and links it.
- **Shared key aroma compounds**: two ingredients whose sourced profiles both name the same compound as dominant or characteristic. The compound shows on hover.
- **Flavor notes in common**: two ingredients whose sourced flavor notes share a direction ("Both earthy"). Bitter, salty and pungent in common don't count.
- **Acid and fat against the heat**: an acid or oil base in a mix with heat gets a general line, shown only when PepperScale doesn't already list that pairing.

The first six pairs show; the rest sit behind "Show more". The headline is about evidence, not taste: "Good matches" means every flavor ingredient has a match and at least one is a listed pairing, a blend or a shared compound; "Some good matches" counts how many do; "No matches on record yet" says that missing data isn't a clash. Salt and neutral bases aren't expected to match. Typed-in ingredients the pairing data doesn't know (water) are listed as not in our data.

To refresh the editorial pairings and recipes, run `app/scripts/build_bench_data.py`, then the two `build/` scripts, then the bench build again (they read ingredient names from `bench.json`). A Wikidata pilot (CC0) was tried on 2026-12-19 and left out: it added few pairs beyond PepperScale's recipes.

Congruence/contrast/synergy labels and the flavor chord were removed from the bench on 2026-12-19 so the tool doesn't lean on the book. The data build still carries pairing types and aroma groups.

## Pro tools

Free/Pro is decided: facts and readings free, workshop tools Pro at $3 a month or $20 a year, no trial. The first three Pro tools are built: account with cloud saves, batch scaler, recipe card. Billing runs through Zylvie (below).

- **Account Worker** (`src/worker.js`): answers `/api/*` only; every other path is the static site. Sign-in is by a 6-digit code emailed from signin@flavorarchitect.com (Cloudflare Email Service, on the account's Workers Paid plan). Codes last 15 minutes, allow 5 wrong tries, and one can be sent per minute, 5 an hour per address. Sessions are a 30-day HttpOnly cookie; the database stores only hashes of codes and session tokens. Anyone can sign in; only Pro accounts can use cloud saves.
- **Database**: D1 `flavor-architect` (binding `DB`). The Worker creates its tables on first use; `migrations/0001_accounts.sql` has the same schema. Tables: users (with `pro_until`, which billing will set), login_codes, sessions, builds.
- **Billing (Zylvie)**: Pro is sold from the "Flavor Architect" store in Zylvie. Zylvie posts signed webhooks to `/api/zylvie/webhook` for new subscriptions and cancellations; the Worker checks the HMAC-SHA1 `Zylvie-Signature` header against `ZYLVIE_WEBHOOK_SECRETS` (one secret per Zylvie workflow, comma-separated) and stores the subscription by the buyer's email. An account is Pro while it has a subscription that is active, trialing or past_due and whose `cancel_at` (if any) is still ahead, so a cancelled member keeps Pro until the end of the period they paid for. A daily cron asks Zylvie's `subscriptions/verify` API for each live subscription's status (needs the `ZYLVIE_API_KEY` secret) to catch failed payments or a missed webhook. Buyers must sign in with the email they paid with. The home page's Pro buttons go to the two Zylvie products (Pro monthly, $3; Pro yearly, $20; links in `public/pro.js` and `public/index.html`). After paying, Zylvie sends buyers to `/bench/?welcome=pro`, which opens sign-in with a note to use the email they paid with. Only the two Pro products count (`ZYLVIE_PRODUCT_IDS` in wrangler.jsonc), which also keeps Zylvie's sample test events from creating a subscription. Zylvie pings the URL when a workflow is saved and needs a 200 back, so unsigned requests, and every request before `ZYLVIE_WEBHOOK_SECRETS` is set, get a 200 and change nothing.
- **Who is Pro**: decided on the server from a Zylvie subscription (above), `users.pro_until`, or the `PRO_EMAILS` secret (comma-separated emails, set in the Worker's dashboard settings, for the owner and testers). Preview builds (one per branch or pull request) use a separate database, `flavor-architect-preview`, and treat every signed-in account as Pro so cloud saves can be tried.
- **The Pro gate** in the browser is `public/pro.js`. `proStatus()` asks `/api/me`. Cloudflare preview links and localhost also unlock the scaler and card ("Pro preview") so they can be tried. The scaler and card run in the browser, so their gate can be got around; cloud saves are checked again on the server.
- **Cloud saves**: when a Pro account is signed in, Save writes to the account (a build with the same name is updated), and the Saved builds list shows the account's builds. Builds saved in the browser before signing in can be copied up with one click; they stay in the browser too.
- **Batch scaler** (card under Kindred recipes): type a batch size in grams, kilograms, ounces or pounds and get each ingredient's weight from its share of the parts. Metric batches read in grams, imperial in ounces. Builds loaded from a classic's spoon amounts get a warning that their parts are volume. Weights only: no yield, shelf-life, pH or safety output.
- **Recipe card** ("Recipe card" button): a printable card of the build with parts, share, weights if a batch size is set, the rough heat estimate if there's a pepper, the maker's notes and every credit (the classic it started from, each ingredient's PepperScale or SPICEography page and cited sources). "Save as PDF" in the print window makes the PDF. No Amazon links, prices or popularity figures, and no yield, shelf-life, pH or safety fields.
- **Free save cap:** Free keeps 10 builds in this browser. Saving over a build with the same name always works, and the cap never deletes anything already saved.
- Notes and batch size are part of the build, so they travel in "Copy link" too.

## What it doesn't do

- No food-safety, shelf-life, pH or canning guidance. The footer points users to a process authority.
- Pro can't be bought until the Zylvie product and checkout link are live; the home page's Pro button is still a placeholder.
