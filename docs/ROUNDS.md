# Running a data round

A round brings the ledger up to date: new posts, new statements, new outcomes, a new snapshot. It is meant to be run now and then, not left running. `pnpm data:round` prints what each stage still has to do and the next command; run it before you start and after every stage.

Every script takes `--today YYYY-MM-DD` (default: the system date). Use one date for the whole round. Run ids carry it (`extract-2026-12-04`, `intake-2026-12-04`), and the merge stamps each item with the date in its coder file's run id.

## The right tool for each stage

| Stage | Tool | Why this tool | Cost |
|---|---|---|---|
| List and fetch Substack posts | Substack's own API (`fetch-archive.ts`, `fetch-posts.ts`) | Complete and free | Free, one request a second |
| Collect LinkedIn posts | Exa search and fetch, driven by one agent | Exa returns full post text and dates; LinkedIn has no feed | About 50 searches a person |
| Collect X posts | `fetch-x.ts` (free FxTwitter proxy), or a paid scraper | Exa no longer indexes X | Free but flaky; a scraper is about $0.15 per 1,000 posts |
| Decide which posts to read | Gate: a decision model (TypeSafe Jev) | A yes/no question with a rubric; 135 ms a call | About $0.10 for 1,150 essays |
| Find statements in a post | Finder agent on a mid-size model (Sonnet) | Reading for recall; quotes are checked by script afterwards | About 125,000 tokens for a 12,000-word packet |
| Decide which statements need two coders | Gate, then one screener agent | Most statements are plainly not forecasts; the screener takes those the gate scores below 0.10 or labels out of area | Under $0.01 per 350 statements, plus one agent per 120 |
| Code admitted statements | Coders A and B, independent, on the strongest model | Judgement that sets the score; disagreement voids the item | Two agents per 40 statements |
| Notice an outcome changed | `watch-outcomes.ts` (openFDA, ClinicalTrials.gov) | Structured public sources answer this exactly | Free |
| Resolve an event | Blind resolver agent with web search | Needs reading and sourcing; a decision model on headlines got 19 of 137 wrong | One agent per 8 events |
| Challenge an outcome | Adversarial recheck agent | Six of the first 44 outcomes were overturned this way | One agent per 10 outcomes |

A decision model never admits, rejects or resolves anything. It only decides what a more careful reader looks at, and a seeded 20 percent of what it skips is still read (the audit sample).

## The stages

Set these once per shell:

```bash
export PATH="$PWD/node_modules/.bin:$PATH"
export ROUND_DATE=2026-12-04        # the round date; the scripts read it when --today is absent
export TYPESAFE_API_KEY=...         # for the gate
```

### 1. Collect

Substack, per forecaster that has one in `data/sources.json`:

```bash
tsx scripts/fetch-archive.ts --forecaster owen
tsx scripts/fetch-posts.ts --forecaster owen
tsx scripts/pipeline/gate.ts posts --forecaster owen
tsx scripts/build-packets.ts --forecaster owen --free --gate --since <last round> --prefix round-$ROUND_DATE
```

Paid posts need the owner's logged-in browser (`prompts/paid-capture.md`).

X and LinkedIn share one path. A collector writes `data/raw/social/<forecaster>/<channel>.json`, an array of `{ id, url, date, title, text }`:

```bash
tsx scripts/fetch-x.ts --forecaster angermayer                      # X; saves every ten pages, adds to the file already there
tsx scripts/pipeline/gate.ts social --forecaster angermayer --channel x
tsx scripts/build-social-packets.ts --forecaster angermayer --channel x --gate --prefix angermayer-x-$ROUND_DATE
```

`fetch-x.ts` reads a free, unofficial proxy: about a third of its calls fail and are retried, and how far back it reaches changes from day to day. Run it again when it stops early. For a complete timeline, export one from a paid scraper or the X API into the same file shape.

The owner's logged-in X tab can fill a gap by search, through `scripts/social-receiver.ts` (the page hands its posts to `http://127.0.0.1:8788/recv`; no cookie crosses). Keep it small so the account is not flagged: a handful of searches a round, one scroll every five seconds or slower, and never a whole timeline (a busy account posts thousands of times a year). Search by forecast words, for example `from:<handle> (predict OR prediction OR "I expect" OR "I bet" OR forecast OR "will be approved") until:<first stored date>`, and say in `data/sources.json` that those posts are a keyword sample. A long post shows cut short in search; fetch its full text from the free proxy by id.

For LinkedIn, an agent with Exa searches the person's posts, fetches each one and writes the same file. Neither file is committed: it is other people's text.

Interviews, podcasts and articles have no feed. A research agent sweeps the open web and writes a sweep file in `data/research/`, and `import-sweep.ts <forecaster> <file>` adds its rows.

### 2. Find

One finder agent per packet, with `prompts/extract.md`, writing `data/statements/raw/<prefix>-NN.json`. Then:

```bash
tsx scripts/pipeline/census-append.ts owen --prefix round-$ROUND_DATE
tsx scripts/pipeline/census-append.ts angermayer --prefix angermayer-x-$ROUND_DATE --channel x
```

The script checks every quote against the stored text, drops what the census already holds and continues the numbering. Existing ids never change.

### 3. Code

```bash
tsx scripts/pipeline/gate.ts statements
tsx scripts/pipeline/build-coding-packets.ts --new --gate
```

- `screen-NN.json`: one screener agent each (`prompts/screen.md`), writing `coder-s-screen-NN.json`. It holds the statements the gate scored below its threshold or labelled with a reason code in `screen_choices` (`gate-config.json`; today only OUT_OF_AREA).
- `code-NN.json`: coder A (`prompts/intake-a.md`) and coder B (`prompts/intake-b.md`), separate agents, run id `intake-$ROUND_DATE`. They read `data/intake/packets/registry-view.json`, not the full registry.
- Run `build-coding-packets.ts --new --gate` again: statements the screener admitted now go to coders A and B.
- `check-coding.ts <file>` on every coder file; `build-tiebreak-packet.ts --new`, then coder C on the splits.

### 4. Registry and merge

```bash
tsx scripts/pipeline/consolidate-registry.ts prep        # lists proposals not yet mapped
# a consolidation agent (prompts/registry-consolidate.md) writes data/intake/registry-groups-N.json and registry-entries-N-*.json;
# a group that is an event the registry already holds carries existing_id and gets no entry
tsx scripts/pipeline/consolidate-registry.ts assemble --groups data/intake/registry-groups-N.json --entries registry-entries-N-
tsx scripts/pipeline/consolidate-registry.ts apply
tsx scripts/pipeline/intake-merge.ts
tsx scripts/pipeline/freeze.ts <release>                 # before any outcome is looked up
```

### 5. Resolve and recheck

```bash
tsx scripts/pipeline/watch-outcomes.ts                   # prints the events that are due or whose source changed
tsx scripts/pipeline/build-resolution-packets.ts 8 --missing --ids <due ids> --prefix resolve-N
# resolver agents write data/registry/resolved/resolve-N-NN.json
tsx scripts/pipeline/apply-outcomes.ts --only resolve-N
tsx scripts/pipeline/intake-merge.ts                     # settles the prospective tag
tsx scripts/pipeline/freeze.ts check                     # the intake files match the freeze, apart from that tag
# set as_of in data/rules/version.json and the date in data/VERSION to the round date: items due by then now score
pnpm snapshot
tsx scripts/pipeline/build-recheck-packets.ts 10 --scored --prefix recheck-N
# recheck agents write data/registry/rechecked/recheck-N-NN.json
tsx scripts/pipeline/apply-rechecks.ts --only recheck-N
```

`--scored` rechecks every outcome that moves a score, including "not occurred"; a rechecker that finds the event has happened since the last look overturns it. A re-resolved event gets a new outcome version; the old one goes to the audit log and its recheck is done again.

### 6. Release

Update `collected_through` in `data/sources.json` and each forecaster's coverage period and sources in `data/forecasters.json`, and add a row to `data/corrections.json` saying what the round changed (published numbers move). Then:

```bash
pnpm snapshot && pnpm validate && pnpm test && pnpm build
```

## The December 2026 round, for scale

The first round, run on 4 December 2026 in one sitting. Use it to judge what a round costs.

| Stage | Volume | What it took |
|---|---|---|
| Collect | 33 new Muir posts (5 paid), 24 Angermayer posts, 230 LinkedIn posts, 1,437 X posts | Free APIs, two search agents for LinkedIn, the owner's browser for the paid posts and for four X searches |
| Gate | About 2,800 posts and 634 statements scored | Well under a dollar |
| Find | 641 posts read in 19 packets | 17 mid-size agents, about 130,000 tokens each |
| Screen | 319 statements | 5 agents, about 105,000 tokens each |
| Code | 359 statements in 10 packets | 20 agents (A and B), about 150,000 tokens each, plus two tiebreaks |
| Registry | 14 proposals, 9 new events | 1 agent |
| Resolve | 13 events | 2 agents with web search, about 240,000 tokens each |
| Recheck | 30 outcomes | 4 agents with web search, about 210,000 tokens each, plus one fact-finder for the two escalations |

Result: 738 statements added, 32 scored items, 9 events, 1 outcome overturned, 2 escalated and then upheld on the primary documents. Agent counts are exact; token figures are rounded from the runs that reported them.

## Do not run these again

They rebuild release 1 from scratch and would renumber or re-stamp published data:

- `census-merge.ts` renumbers the primary forecaster's census. Use `census-append.ts`.
- `build-coding-packets.ts` without `--new` deletes every packet.
- `apply-outcomes.ts` and `apply-rechecks.ts` without `--only` replay every file with the September stamp.
- `prefilter-audit.ts` and `import-comparators.ts` belong to release 1.

## Adding a forecaster

1. Add the slug to `FORECASTER_SLUGS` in `lib/data/schema.ts` and a row to `data/forecasters.json` (name, affiliations with aliases, coverage period).
2. Add the channels to `data/sources.json`: a `substack` channel needs `host`; `x` and `linkedin` need `handle`.
3. Run the stages above with `--forecaster <slug>`. Every script loops over `data/forecasters.json`; none names a person.

The first forecaster in `data/sources.json` (`primary`) keeps the release-1 paths (`data/raw/archive.json`, `data/raw/posts`). Every other forecaster gets `data/raw/archive-<slug>.json` and `data/raw/comparators/<slug>/posts`.

## Adding a channel

Write a collector that produces `data/raw/social/<forecaster>/<channel>.json` in the shape above, add the channel to `data/sources.json`, and use the X commands with `--channel <name>`. The gate question, the finder prompt and the census step do not change. Check the gate threshold on the first batch before trusting it: score the posts, have the finder read all of them once, and count how many statement-bearing posts fall below the threshold (`scripts/experiments/` has the scripts used for Substack and LinkedIn).

## What keeps a round honest

- Coders and resolvers never see outcomes or each other. The merge voids an item when the two coders disagree on the event or the deadline.
- The gate is audited in every round: the finder still reads 20 percent of the posts it skipped, and the screener sees every statement it scored low.
- Intake is frozen and hashed before resolution. `freeze.ts check` fails if anything but the prospective tag has changed since.
- An item coded before its check date, on an event that had not yet happened, carries the `prospective` tag. Rounds are what produce these.
- Every script appends what it did to `data/audit/log.jsonl`.
