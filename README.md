# psychiatry-pundit-scorer

Scores public predictions in interventional psychiatry and psychedelic medicine by Brier score. It is live at [psych-forecast-ledger.vercel.app](https://psych-forecast-ledger.vercel.app), where the site calls itself Forecast Ledger.

[![Forecast Ledger: the overview, with the leaderboard](docs/screenshot.jpg)](https://psych-forecast-ledger.vercel.app)

Scored, sourced predictions in interventional psychiatry and psychedelic medicine. The primary subject is Owen Scott Muir, MD (The Frontier Psychiatrists); Christian Angermayer and Rick Doblin are comparators. The site is a static Next.js build from JSON data that is validated by schemas at build time. Every number on a page traces to a quote, a rule and a source.

## Method in one paragraph

Each person's number is a Brier score on checkable claims. A claim is admitted when the person said in public, on a known date, that a specific thing would or would not happen, and a third party decides the outcome. A claim with a deadline in the person's words is checked at that deadline; a claim with no deadline is checked 24 months after it was made (rules 1.1.0; rules 1.0 scored dated claims only). Words become probabilities through a fixed lexicon (will 0.90, probably 0.70, may 0.50, unlikely 0.30, never 0.10); stated numbers are used as stated. Two independent coders map each claim to a registry event and a deadline; a mismatch voids the item. The registry accepts only events inside the five area definitions; a proposal outside them returns the statement to not admitted (OUT_OF_AREA). Items enter the score only after their deadline or window passes. One event counts once per person. The dated-only score stays visible as a view and a sensitivity variant. The full method, tables and thresholds live in `data/rules/` and on `/methodology`.

## Layout

- `data/rules/` versioned rules: lexicon, anchor table, templates, reason codes, base-rate table, thresholds.
- `data/census/` every forward-looking statement found (the census, before coding).
- `data/statements/` the census with its final status per forecaster; `data/intake/` admitted items and coder B's independent fields; `data/intake/freeze.json` hashes.
- `data/registry/` event registry, outcomes (one per event), rechecks, ground-truth timeline.
- `data/generated/scores.json` the committed score snapshot; `scripts/check-drift.ts` fails the build when it is stale.
- `data/raw/` the archive list, the paid manifest, the coverage list and the packet indexes. The post text itself is fetched locally and is not committed (see Source text).
- `lib/score/` pure scoring library (Brier, cluster bootstrap, Wilson, calibration, kappa, panels, leaderboard); `lib/data/` schemas, loader, derive layer.
- `components/charts/` hand-written SVG charts with pure layout functions; `app/` pages.
- `data/sources.json` where each forecaster publishes, how each channel is collected and how far.
- `scripts/` and `scripts/pipeline/` data collection and the coding pipeline; `prompts/` the finder, coder, screener, consolidation, resolver and recheck instructions; `scripts/experiments/` the measurements behind the gate thresholds.

## Run it

You need Node 24 (see `.nvmrc`) and [pnpm](https://pnpm.io). Everything the site shows is committed in `data/`, so there is nothing to configure and no environment variables.

```bash
git clone https://github.com/itsmartinwho/psychiatry-pundit-scorer.git
cd psychiatry-pundit-scorer
pnpm install
pnpm dev             # http://localhost:3000
```

The other commands:

```bash
pnpm test            # scoring, charts, components
pnpm validate        # schemas and referential rules
pnpm snapshot        # recompute data/generated/scores.json
pnpm build           # validate, drift check, static build
```

## Running a data round

A round brings the ledger up to date: new posts, new statements, new outcomes, a new snapshot. [docs/ROUNDS.md](docs/ROUNDS.md) is the runbook: the commands for each stage, the tool each stage uses and why, and how to add a forecaster or a channel. `pnpm data:round` reads the files and prints what each stage still has to do.

A round is cheap because each stage uses the smallest tool that does the job. Each choice was measured against the committed labels before it went in (`scripts/experiments/`, 4 December 2026).

- **Collection** uses free structured sources where they exist: Substack's API for posts (`--forecaster <slug>` for any forecaster in `data/sources.json`), a free X proxy (`pnpm data:x`), openFDA and ClinicalTrials.gov for outcomes. LinkedIn and interviews need a search agent.
- **Gate** (`scripts/pipeline/gate.ts`, settings in `gate-config.json`). A decision model (TypeSafe Jev, about $0.04 per million input tokens) scores how likely a post or a statement is to hold an admissible forecast. It never admits or rejects anything; it decides what a more careful reader looks at.
  - Posts: the finder skips essays that score below 0.10 and social posts below 0.05, and still reads a seeded 20 percent of them as an audit sample. On Muir's archive every one of the 47 posts with an admitted or void statement scores above 0.10, and 54 percent of the other 1,100 fall below it.
  - Statements: those below 0.10 go to a screener instead of two coders. On 227 admitted or void statements and 600 sampled rejections, 226 score above 0.10 and 52 percent of the rejections fall below it. Statements the gate labels out of area go to the screener too: none of the 73 that both coders read in the December 2026 round was admitted.
- **Screener** (`prompts/screen.md`). One coder decides admission only for the low-scoring statements. A rejection settles the statement (`coders.gate` is `screen`); an admission sends it to coders A and B, so every admitted item is still double-coded.
- **Outcome watch** (`pnpm data:watch`). Lists the events whose check date has passed since the last look and replays the openFDA and ClinicalTrials.gov queries behind recorded outcomes. It costs nothing, writes no outcome, and tells the blind resolver where to look.
- **Judgement stays with the strongest readers.** Two independent coders set every admitted item, a blind resolver with web search sets every outcome, and an adversarial recheck challenges every outcome that moves a score. A decision model was tested as a resolution judge and rejected: it disagreed with 19 of 137 recorded outcomes.

The gate needs `TYPESAFE_API_KEY`. Without `--gate` the packet builders behave as in release 1.

## Site

The pages follow `docs/ux-spec.md`: a masthead with the site name and subject, one page header with the rules stamp, cards named by a noun phrase with a computed takeaway, a glyph legend, a collapsed "How to read" note, and glossary words linked to the method page through the `Term` component. Charts below their minimum n sit in one "Waiting for data" card.

## Pipeline order

Release 1 was built in this order; later rounds follow [docs/ROUNDS.md](docs/ROUNDS.md). fetch-archive, fetch-posts, paid capture (browser session), coverage, build-packets, census extraction (agents), census-merge, import-timeline, import-comparators, build-coding-packets, coder A and coder B (agents), prefilter-audit (coder B's admission check of the set-aside sample), consolidate-registry prep, assemble and apply (a grouping agent with the scope gate, then entry-writing agents, in between), build-tiebreak-packet, tiebreak coder C (agent), intake-merge, freeze, build-resolution-packets, resolver (agents), apply-outcomes, build-recheck-packets, rechecker (agents), apply-rechecks, snapshot, build. Every script appends to `data/audit/log.jsonl`.

## Source text

The posts behind the quotes are not in this repo. They are Owen Scott Muir's writing, and some of it is paid. **Paid posts have been removed from the public repo.** Each quote on the site stays short and links to its post.

The site, the tests and `pnpm build` do not need the text. `pnpm validate` uses it to check every quote against its post. Without it, validate says so in one line and skips that check.

To fetch it again, run the first steps of the pipeline above:

- `pnpm data:posts` fetches the free posts into `data/raw/posts/`. It makes one request a second, so it takes about 15 minutes. It reads `data/raw/archive.json`, which is committed.
- Paid posts are not in the repo and you cannot fetch them without your own paid subscription to The Frontier Psychiatrists. Read them in your own logged-in browser and save each body into `data/raw/paid/` with `pnpm data:receiver` or `scripts/save-post-text.ts`. `prompts/paid-capture.md` has the steps. The scripts never read your cookies.
- `pnpm data:coverage` checks what you have against the archive. Run it after the fetch. With no text it rewrites `data/raw/coverage.json` as all missing, and `git restore data/raw/coverage.json` puts it back.
- `pnpm exec tsx scripts/build-packets.ts` cuts the text into the census packets in `data/raw/packets/`.

`data/raw/posts/`, `data/raw/paid/` and the packet `.md` files are git-ignored. The archive list, the paid manifest and batches, the coverage list and the packet indexes stay committed. They hold titles, dates and word counts, and no body text.

## Licence

MIT, see [LICENSE](LICENSE).

By José (JJ) Martín Quesada, [@itsmartinwho](https://github.com/itsmartinwho).
