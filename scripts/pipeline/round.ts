// Round status: what each stage of a data round still has to do, read from the files alone. It runs nothing and
// costs nothing; run it before a round to plan it and after each stage to see what moved. docs/ROUNDS.md has the
// command and the tool for every stage.
//   tsx scripts/pipeline/round.ts [--today YYYY-MM-DD]
import fs from "node:fs";
import { rel, readJson, norm, today, forecasterSlugs, corpus, socialDocs, socialPath, socialGatePath } from "./common";

const day = today();
const exists = (p: string) => fs.existsSync(rel(p));
const list = (dir: string, re: RegExp): string[] => (exists(dir) ? fs.readdirSync(rel(dir)).filter((f) => re.test(f)).sort() : []);
const todo: string[] = [];
const line = (stage: string, text: string, next?: string) => { console.log(`${stage.padEnd(11)} ${text}`); if (next) todo.push(`${stage}: ${next}`); };

type Channel = { channel: string; method: string; coverage?: string; collected_through?: string; handle?: string; host?: string; sweep_files?: string[] };
const sources = readJson<{ forecasters: Record<string, { channels: Channel[] }> }>(rel("data/sources.json")).forecasters;
type Row = { id: string; quote: string; prefilter: unknown; statement_date: string; source: { type: string } };
const census = new Map<string, Row[]>(forecasterSlugs().map((s) => [s, exists(`data/census/${s}.json`) ? readJson<Row[]>(rel(`data/census/${s}.json`)) : []]));

console.log(`Round status as of ${day}\n\n1. Collection`);
// posts the finder has read or the gate has skipped, from every packet index
const packed = new Set<string>();
for (const f of list("data/raw/packets", /-index\.json$/)) for (const p of readJson<{ posts: { slug: string }[] }[]>(rel("data/raw/packets", f))) for (const x of p.posts) packed.add(x.slug);
for (const f of list("data/raw/packets", /-gate\.json$/)) for (const s of readJson<{ skipped: string[] }>(rel("data/raw/packets", f)).skipped ?? []) packed.add(s);
for (const slug of forecasterSlugs()) {
  const rows = census.get(slug) ?? [];
  for (const c of sources[slug]?.channels ?? []) {
    const label = `${slug}/${c.channel}`;
    if (c.method === "none") { line(label, `not collected${c.handle ? ` (@${c.handle})` : ""}`); continue; }
    let text = `${c.method}, coverage ${c.coverage ?? "?"}, read through ${c.collected_through ?? "?"}`;
    if (c.channel === "substack") {
      const cp = corpus(slug);
      if (!exists(cp.archive)) { line(label, `${text}; no archive list yet`, `tsx scripts/fetch-archive.ts --forecaster ${slug}`); continue; }
      const archive = readJson<{ slug: string; audience: string; type: string; post_date: string }[]>(rel(cp.archive)).filter((r) => r.type !== "restack");
      const has = (s: string) => cp.postDirs.some((d) => exists(`${d}/${s}.json`));
      const free = archive.filter((r) => r.audience === "everyone");
      const noBody = free.filter((r) => !has(r.slug)).length;
      const paidMissing = archive.filter((r) => r.audience !== "everyone" && !has(r.slug)).length;
      const gate = exists(cp.gate) ? readJson<{ scores: Record<string, number> }>(rel(cp.gate)).scores : {};
            const packable = (s: string): boolean => { const f = cp.postDirs.map((d) => `${d}/${s}.json`).find(exists); if (!f) return false; const rec = readJson<{ text?: string; audience?: string; complete?: boolean }>(rel(f)); return !!rec.text?.trim() && (rec.audience === "everyone" || rec.complete !== false); };
      const unscored = archive.filter((r) => packable(r.slug) && !(r.slug in gate)).length; // a post with no text (audio, video) has nothing to score
      // the finder gets a post when it has text and, if paid, the whole body (the rule build-packets.ts applies)
      const unread = archive.filter((r) => has(r.slug) && !packed.has(r.slug) && packable(r.slug)).length;
      const newest = archive.reduce((m, r) => (r.post_date > m ? r.post_date : m), "").slice(0, 10);
      text += `; archive ${archive.length} posts to ${newest}; ${noBody} free without text, ${paidMissing} paid without text, ${unscored} without a gate score, ${unread} not yet given to the finder`;
      line(label, text, noBody ? `tsx scripts/fetch-posts.ts --forecaster ${slug}` : unscored ? `tsx scripts/pipeline/gate.ts posts --forecaster ${slug}` : unread ? `tsx scripts/build-packets.ts --forecaster ${slug} --gate --since <date> --prefix <name>, then the finder and census-append.ts` : undefined);
      continue;
    }
    const seen = rows.map((r) => norm(r.quote));
    let open = 0;
    for (const f of c.sweep_files ?? []) if (exists(f)) for (const p of readJson<{ predictions: { quote: string }[] }>(rel(f)).predictions) { const q = norm(p.quote.replace(/^PARAPHRASE:\s*/i, "").trim().replace(/\s+/g, " ").slice(0, 600)); if (q.length >= 12 && !seen.some((e) => e === q || e.includes(q) || q.includes(e))) open++; }
    if (c.sweep_files?.length) text += `; ${open} sweep rows not in the census`;
    // X and LinkedIn: the doc store a collector wrote, its gate scores and the posts no packet index lists yet
    let social: string | undefined;
    if (exists(socialPath(slug, c.channel))) {
      const docs = socialDocs(slug, c.channel).filter((d) => d.text.trim()); // a post with no text is an image or a video
      const gate = exists(socialGatePath(slug, c.channel)) ? readJson<{ scores: Record<string, number> }>(rel(socialGatePath(slug, c.channel))).scores : {};
      const unscored = docs.filter((d) => !(d.id in gate)).length, unread = docs.filter((d) => !packed.has(d.id)).length;
      text += `; ${docs.length} posts stored, ${unscored} without a gate score, ${unread} not yet given to the finder`;
      if (unread) social = `${unscored ? `tsx scripts/pipeline/gate.ts social --forecaster ${slug} --channel ${c.channel}, then ` : ""}tsx scripts/build-social-packets.ts --forecaster ${slug} --channel ${c.channel} --gate --prefix ${slug}-${c.channel}-${day}, then the finder and census-append.ts --channel ${c.channel}`;
    }
    line(label, text, open ? `tsx scripts/pipeline/import-sweep.ts ${slug} <sweep file>` : social);
  }
}

console.log("\n2. Intake");
type Rec = { id: string; admit: boolean; event?: { ref?: string } | null; condition?: { ref?: string } | null };
const coder = (letter: string): Map<string, Rec> => { const m = new Map<string, Rec>(); for (const f of list("data/intake/coded", new RegExp(`^coder-${letter}-.*\\.json$`))) for (const r of readJson<{ records: Rec[] }>(rel("data/intake/coded", f)).records ?? []) m.set(r.id, r);
  // the lookup intake-merge.ts uses: the plain id first, then the first half of a split compound claim
  const byStatement = new Map<string, Rec>(); for (const id of m.keys()) { const base = id.replace(/-[ab]$/, ""); const r = m.get(base) ?? m.get(`${base}-a`); if (r) byStatement.set(base, r); } return byStatement; };
const A = coder("a"), B = coder("b"), C = coder("c"), S = coder("s");
const gateScores = exists("data/intake/gate.json") ? readJson<{ scores: Record<string, unknown> }>(rel("data/intake/gate.json")).scores : {};
const all = [...census.values()].flat();
const openRows = all.filter((r) => !r.prefilter && !A.has(r.id) && !(S.has(r.id) && !S.get(r.id)!.admit));
const unscored = openRows.filter((r) => !(r.id in gateScores) && !S.has(r.id)).length;
const promoted = openRows.filter((r) => S.get(r.id)?.admit).length;
line("census", `${all.length} statements; ${openRows.length} uncoded (${unscored} without a gate score, ${promoted} admitted by the screener and waiting for coders A and B)`, openRows.length ? (unscored ? "tsx scripts/pipeline/gate.ts statements" : "tsx scripts/pipeline/build-coding-packets.ts --new --gate, then the screener and coders A and B") : undefined);
const half = [...A.keys()].filter((id) => !B.has(id)).length + [...B.keys()].filter((id) => !A.has(id) && all.some((r) => r.id === id && !r.prefilter)).length;
const splits = [...A.keys()].filter((id) => B.has(id) && A.get(id)!.admit !== B.get(id)!.admit && !C.has(id)).length;
line("coding", `${A.size} statements coded by A, ${B.size} by B; ${half} with only one coder; ${splits} admission splits without a tiebreak`, half ? "run the missing coder on its packet" : splits ? "tsx scripts/pipeline/build-tiebreak-packet.ts --new, then coder C" : undefined);
const map = exists("data/intake/registry-map.json") ? readJson<Record<string, string>>(rel("data/intake/registry-map.json")) : {};
let unmapped = 0;
for (const [letter, recs] of [["A", A], ["B", B], ["C", C]] as const) for (const r of recs.values()) for (const ev of [r.event, r.condition]) if (r.admit && C.get(r.id.replace(/-[ab]$/, ""))?.admit !== false && ev?.ref?.startsWith("new:") && !(`${letter}:${ev.ref}` in map)) unmapped++;
line("registry", `${unmapped} event proposals not yet mapped to the registry`, unmapped ? "tsx scripts/pipeline/consolidate-registry.ts prep, the grouping and entry agents, then assemble and apply" : undefined);
const statements = forecasterSlugs().reduce((n, s) => n + (exists(`data/statements/${s}.json`) ? readJson<unknown[]>(rel(`data/statements/${s}.json`)).length : 0), 0);
line("merge", `${statements} statements in the ledger files, ${all.length} in the census`, statements !== all.length || unmapped === 0 && openRows.length === 0 && statements !== all.length ? "tsx scripts/pipeline/intake-merge.ts, then freeze.ts <release>" : undefined);

console.log("\n3. Resolution");
const events = readJson<{ id: string }[]>(rel("data/registry/events.json"));
type Outcome = { event_id: string; state: string; checked_through: string; resolved_at: string };
const outcomes = new Map(readJson<Outcome[]>(rel("data/registry/outcomes.json")).map((o) => [o.event_id, o]));
const noOutcome = events.filter((e) => !outcomes.has(e.id)).map((e) => e.id);
type Item = { event_id: string; deadline: string | null; statement_date: string };
const undatedMonths = readJson<{ undated_window_months: number }>(rel("data/rules/thresholds.json")).undated_window_months;
const addMonths = (d: string, m: number) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCMonth(t.getUTCMonth() + m); return t.toISOString().slice(0, 10); };
const due = new Set<string>();
for (const s of forecasterSlugs()) if (exists(`data/intake/${s}.json`)) for (const it of readJson<Item[]>(rel(`data/intake/${s}.json`))) {
  const check = it.deadline ?? addMonths(it.statement_date, undatedMonths);
  const o = outcomes.get(it.event_id);
  if (o && check <= day && o.state === "not_occurred" && o.checked_through < check) due.add(it.event_id);
}
line("outcomes", `${events.length} events, ${noOutcome.length} without an outcome, ${due.size} whose check date has passed since the last look${due.size ? ` (${[...due].sort().join(" ")})` : ""}`, noOutcome.length || due.size ? `tsx scripts/pipeline/build-resolution-packets.ts 8 --missing${due.size ? ` --ids ${[...due].sort().join(",")}` : ""} --prefix <resolve-N>, the resolver, then apply-outcomes.ts --only <resolve-N>` : undefined);
const rechecked = new Map<string, string>();
if (exists("data/registry/rechecks.json")) for (const r of readJson<{ event_id: string; rechecked_at: string }[]>(rel("data/registry/rechecks.json"))) if ((rechecked.get(r.event_id) ?? "") < r.rechecked_at) rechecked.set(r.event_id, r.rechecked_at);
// outcomes that move a score in the last snapshot: an item on the event is scored true, false or known true
const scoredEvents = new Set<string>(exists("data/generated/scores.json") ? readJson<{ items: { event_id: string; state: string }[] }>(rel("data/generated/scores.json")).items.filter((i) => ["true", "false", "known_true"].includes(i.state)).map((i) => i.event_id) : []);
const stale = [...scoredEvents].filter((id) => outcomes.has(id) && !((rechecked.get(id) ?? "") >= outcomes.get(id)!.resolved_at));
line("rechecks", `${scoredEvents.size} outcomes move a score in the last snapshot; ${stale.length} of them have no recheck of their current version`, stale.length ? "pnpm snapshot, then tsx scripts/pipeline/build-recheck-packets.ts 10 --scored --prefix <recheck-N>, the rechecker, then apply-rechecks.ts --only <recheck-N>" : undefined);

console.log("\n4. Release");
const asOf = readJson<{ as_of: string }>(rel("data/rules/version.json")).as_of;
const scoresAsOf = exists("data/generated/scores.json") ? readJson<{ as_of: string }>(rel("data/generated/scores.json")).as_of : "none";
line("snapshot", `rules as_of ${asOf}, data/VERSION ${fs.readFileSync(rel("data/VERSION"), "utf8").trim()}, score snapshot as of ${scoresAsOf}`, asOf < day && (todo.length > 0 || scoresAsOf < day) ? "set as_of in data/rules/version.json and data/VERSION to the round date, then pnpm snapshot and pnpm build" : undefined);
console.log(todo.length ? `\nNext:\n${todo.map((t) => `  ${t}`).join("\n")}` : "\nNothing pending.");
