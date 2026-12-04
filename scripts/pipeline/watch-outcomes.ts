// Outcome watch: says which registry events need the blind resolver again, at no model cost.
// It never writes an outcome. It does two things:
//   due      every pending item whose deadline has passed since its event was last checked -> the event must be
//            re-resolved before the item can score
//   changed  for outcomes whose evidence cites a structured public source, the query is replayed and its
//            fingerprint compared with the last run (data/registry/watch.json). A change is a reason to look,
//            not a verdict: openFDA Drugs@FDA and device queries (result count, newest submission date) and
//            ClinicalTrials.gov records (status, primary completion date, results posted).
// Feed the printed event ids to `build-resolution-packets.ts` and the resolver, then `build-recheck-packets.ts`.
//
//   tsx scripts/pipeline/watch-outcomes.ts [--today YYYY-MM-DD] [--dry]     (--dry: do not write watch.json)
import fs from "node:fs";
import { rel, readJson, writeJson, appendAudit, sha256 } from "./common";

type Outcome = { event_id: string; state: string; checked_through: string; evidence: { url: string; title?: string }[] };
type Event = { id: string; template: string; title: string };
type Print = { url: string; kind: "openfda" | "ctgov"; status: number; total?: number; newest?: string; fields?: string; hash: string };
type Watch = { checked_at: string; events: Record<string, Print[]> };

const today = process.argv.includes("--today") ? process.argv[process.argv.indexOf("--today") + 1] : new Date().toISOString().slice(0, 10);
const dry = process.argv.includes("--dry");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(url: string): Promise<{ status: number; json: unknown }> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "forecast-ledger-watch/1.0", Accept: "application/json" } });
      if ((res.status === 429 || res.status >= 500) && attempt < 3) { await sleep(2000 * (attempt + 1)); continue; }
      let json: unknown = null;
      try { json = await res.json(); } catch { /* not JSON */ }
      return { status: res.status, json };
    } catch (e) {
      if (attempt >= 3) return { status: -1, json: String(e) };
      await sleep(2000 * (attempt + 1));
    }
  }
}

async function openfda(url: string): Promise<Print> {
  const { status, json } = await get(url);
  const j = (json ?? {}) as { meta?: { results?: { total?: number } }; results?: { submissions?: { submission_status_date?: string }[]; decision_date?: string }[] };
  const total = status === 200 ? j.meta?.results?.total ?? 0 : 0; // openFDA answers 404 when nothing matches
  const dates = (j.results ?? []).flatMap((r) => [...(r.submissions ?? []).map((s) => s.submission_status_date ?? ""), r.decision_date ?? ""]).filter(Boolean).sort();
  const newest = dates[dates.length - 1] ?? "";
  return { url, kind: "openfda", status, total, newest, hash: sha256(`${status}|${total}|${newest}`) };
}
async function ctgov(nct: string): Promise<Print> {
  const url = `https://clinicaltrials.gov/api/v2/studies/${nct}?fields=NCTId,OverallStatus,PrimaryCompletionDate,CompletionDate,HasResults`;
  const { status, json } = await get(url);
  const j = (json ?? {}) as { hasResults?: boolean; protocolSection?: { statusModule?: { overallStatus?: string; primaryCompletionDateStruct?: { date?: string }; completionDateStruct?: { date?: string } } } };
  const sm = j.protocolSection?.statusModule;
  const fields = `${sm?.overallStatus ?? "?"}|primary ${sm?.primaryCompletionDateStruct?.date ?? "?"}|complete ${sm?.completionDateStruct?.date ?? "?"}|results ${j.hasResults ?? "?"}`;
  return { url, kind: "ctgov", status, fields, hash: sha256(`${status}|${fields}`) };
}

async function main() {
  const outcomes = readJson<Outcome[]>(rel("data/registry/outcomes.json"));
  const events = new Map(readJson<Event[]>(rel("data/registry/events.json")).map((e) => [e.id, e]));
  const byEvent = new Map(outcomes.map((o) => [o.event_id, o]));
  const items = readJson<{ items: { event_id: string; state: string; deadline: string | null; forecaster: string }[] }>(rel("data/generated/scores.json")).items;

  // 1. due: pending items whose deadline has passed since the event was last checked
  const due = new Map<string, { deadline: string; n: number }>();
  for (const it of items) {
    const o = byEvent.get(it.event_id);
    if (it.state !== "pending" || !it.deadline || it.deadline > today || !o || o.checked_through >= it.deadline) continue;
    const d = due.get(it.event_id);
    due.set(it.event_id, { deadline: d && d.deadline < it.deadline ? d.deadline : it.deadline, n: (d?.n ?? 0) + 1 });
  }
  const soon = new Map<string, string>();
  const horizon = new Date(Date.parse(today) + 45 * 86400e3).toISOString().slice(0, 10);
  for (const it of items) if (it.state === "pending" && it.deadline && it.deadline > today && it.deadline <= horizon && !due.has(it.event_id)) soon.set(it.event_id, soon.has(it.event_id) && soon.get(it.event_id)! < it.deadline ? soon.get(it.event_id)! : it.deadline);

  // 2. changed: replay structured-source evidence
  const file = rel("data/registry/watch.json");
  const prev: Watch = fs.existsSync(file) ? readJson<Watch>(file) : { checked_at: "", events: {} };
  const next: Watch = { checked_at: today, events: {} };
  const changed: { id: string; what: string }[] = [];
  let queries = 0;
  for (const o of outcomes) {
    const fda = [...new Set(o.evidence.map((e) => e.url).filter((u) => u.startsWith("https://api.fda.gov/")))];
    const ncts = [...new Set(o.evidence.flatMap((e) => (e.url.includes("clinicaltrials.gov") ? e.url.match(/NCT\d{8}/g) ?? [] : [])))];
    if (!fda.length && !ncts.length) continue;
    const prints: Print[] = [];
    for (const u of fda) { prints.push(await openfda(u)); queries++; await sleep(250); }
    for (const n of ncts) { prints.push(await ctgov(n)); queries++; await sleep(250); }
    next.events[o.event_id] = prints;
    const before = new Map((prev.events[o.event_id] ?? []).map((p) => [p.url, p]));
    for (const p of prints) {
      const b = before.get(p.url);
      if (p.status !== 200 && p.status !== 404) { changed.push({ id: o.event_id, what: `query failed (HTTP ${p.status}): ${p.url}` }); continue; }
      if (b && b.hash !== p.hash) changed.push({ id: o.event_id, what: p.kind === "openfda" ? `openFDA: ${b.total} -> ${p.total} results, newest ${b.newest || "-"} -> ${p.newest || "-"}` : `ClinicalTrials.gov: ${b.fields} -> ${p.fields}` });
    }
  }
  if (!dry) writeJson(file, next);

  const line = (id: string) => `${id} [${byEvent.get(id)?.state}] ${events.get(id)?.title ?? ""}`;
  console.log(`outcome watch as of ${today}: ${queries} structured queries over ${Object.keys(next.events).length} of ${outcomes.length} events${prev.checked_at ? `, compared with ${prev.checked_at}` : " (first run: baseline only)"}`);
  console.log(`\nDUE: ${due.size} events have a pending item whose deadline has passed since the last check`);
  for (const [id, d] of [...due].sort((a, b) => (a[1].deadline < b[1].deadline ? -1 : 1))) console.log(`  ${line(id)} - deadline ${d.deadline}, ${d.n} item(s), checked through ${byEvent.get(id)?.checked_through}`);
  console.log(`\nSOON: ${soon.size} more events have a pending item due within 45 days`);
  for (const [id, d] of [...soon].sort((a, b) => (a[1] < b[1] ? -1 : 1))) console.log(`  ${line(id)} - deadline ${d}`);
  console.log(`\nCHANGED: ${changed.length} structured-source fingerprints differ from the last run`);
  for (const c of changed) console.log(`  ${line(c.id)} - ${c.what}`);
  const resolve = [...new Set([...due.keys(), ...changed.map((c) => c.id)])].sort();
  console.log(`\nre-resolve: ${resolve.join(" ") || "nothing"}`);
  if (!dry) appendAudit({ script: "watch-outcomes", today, queries, watched_events: Object.keys(next.events).length, due: [...due.keys()].sort(), changed: [...new Set(changed.map((c) => c.id))].sort() });
}
main().catch((e) => { console.error(e); process.exit(1); });
