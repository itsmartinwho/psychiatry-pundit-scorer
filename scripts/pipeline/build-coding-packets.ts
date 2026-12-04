// Coding packets: statements to code (no prefilter) in packets of N, plus a seeded 20 percent sample of
// prefiltered rejects for coder B's admission check. Writes data/intake/packets/code-NN.json and sample-b.json.
import fs from "node:fs";
import { rel, readJson, writeJson, appendAudit, forecasterSlugs } from "./common";
import { mulberry32 } from "../../lib/tokens";
// --gate [t]: statements whose decision-model score (data/intake/gate.json, from gate.ts statements) is below t
// (default: the calibrated threshold in gate-config.json) go to screen-NN.json packets instead: one screener decides
// admission only (prompts/screen.md), with no registry in the packet. A statement the screener admits is promoted to a
// code-NN packet on the next run, so every admitted item is still double-coded. Statements with no score are coded.
const gateOn = process.argv.includes("--gate");
const gateArg = process.argv[process.argv.indexOf("--gate") + 1] ?? "";
const gateT = gateOn ? (/^[0-9.]+$/.test(gateArg) ? Number(gateArg) : readJson<{ statement: { threshold: number } }>(rel("scripts/pipeline/gate-config.json")).statement.threshold) : 0;
const gateScores = gateOn && fs.existsSync(rel("data/intake/gate.json")) ? readJson<{ scores: Record<string, { gate: number; choice?: string }> }>(rel("data/intake/gate.json")).scores : {};
// reason codes the gate is reliable on: a statement it labels with one of these goes to the screener whatever its score
const screenChoices = new Set(gateOn ? readJson<{ statement: { screen_choices?: string[] } }>(rel("scripts/pipeline/gate-config.json")).statement.screen_choices ?? [] : []);
const SIZE = Number((process.argv.slice(2).find((a, i, all) => /^\d+$/.test(a) && all[i - 1] !== "--gate") ?? 40));
// --new: keep the existing packets and coder files; write packets only for statements no coder-A file has coded,
// numbered after the highest existing packet. Used for the sweep rows added after release 1.0.
const onlyNew = process.argv.includes("--new");
type Row = { id: string; forecaster: string; statement_date: string; quote: string; context?: string; source: { url: string; title: string; type: string; post_slug?: string }; extraction: { area_guess?: string; note?: string }; finder: { horizon_text: string; confidence_phrase: string; entities: string[] }; prefilter: { code: string } | null };
const rows: Row[] = [];
for (const f of forecasterSlugs()) { const p = rel(`data/census/${f}.json`); if (fs.existsSync(p)) rows.push(...readJson<Row[]>(p)); }
const forecasters = readJson<{ slug: string; name: string; affiliations: { entity: string; role: string; aliases: string[] }[] }[]>(rel("data/forecasters.json"));
const view = (r: Row) => ({ id: r.id, forecaster: r.forecaster, statement_date: r.statement_date, quote: r.quote, context: r.context ?? "", post_title: r.source.title, source_url: r.source.url, area_guess: r.extraction.area_guess ?? "", horizon_text: r.finder.horizon_text, confidence_phrase: r.finder.confidence_phrase, entities: r.finder.entities, finder_note: r.extraction.note ?? "" });
const dir = rel("data/intake/packets");
const codedDir = rel("data/intake/coded");
const coded = new Set<string>();
if (onlyNew && fs.existsSync(codedDir)) for (const f of fs.readdirSync(codedDir).filter((x) => x.startsWith("coder-a-") && x.endsWith(".json"))) for (const r of readJson<{ records: { id: string }[] }>(rel("data/intake/coded", f)).records ?? []) coded.add(r.id.replace(/-[ab]$/, ""));
// screener records (coder-s-*.json): admit true promotes the statement to full coding, admit false settles it
const screened = new Map<string, boolean>();
if (fs.existsSync(codedDir)) for (const f of fs.readdirSync(codedDir).filter((x) => x.startsWith("coder-s-") && x.endsWith(".json")).sort()) for (const r of readJson<{ records: { id: string; admit: boolean }[] }>(rel("data/intake/coded", f)).records ?? []) screened.set(r.id, r.admit);
const lowScore = (r: Row) => gateOn && r.id in gateScores && (gateScores[r.id].gate < gateT || screenChoices.has(gateScores[r.id].choice ?? "")) && screened.get(r.id) !== true;
const open = rows.filter((r) => !r.prefilter && !(onlyNew && coded.has(r.id)));
const toCode = open.filter((r) => !lowScore(r));
const toScreen = open.filter((r) => lowScore(r) && !screened.has(r.id));
let first = 1;
if (onlyNew) { fs.mkdirSync(dir, { recursive: true }); first = fs.readdirSync(dir).filter((x) => /^code-\d+\.json$/.test(x)).reduce((m, x) => Math.max(m, Number(x.slice(5, -5))), 0) + 1; }
else { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); }
const packets: string[] = [];
for (let i = 0; i < toCode.length; i += SIZE) {
  const name = `code-${String(Math.floor(i / SIZE) + first).padStart(2, "0")}.json`;
  writeJson(rel("data/intake/packets", name), { packet: name, affiliations: Object.fromEntries(forecasters.map((f) => [f.slug, f.affiliations])), statements: toCode.slice(i, i + SIZE).map(view) });
  packets.push(name);
}
const screenPackets: string[] = [];
if (toScreen.length) {
  const firstScreen = fs.readdirSync(dir).filter((x) => /^screen-\d+\.json$/.test(x)).reduce((m, x) => Math.max(m, Number(x.slice(7, -5))), 0) + 1;
  const SCREEN_SIZE = SIZE * 3;
  for (let i = 0; i < toScreen.length; i += SCREEN_SIZE) {
    const name = `screen-${String(Math.floor(i / SCREEN_SIZE) + firstScreen).padStart(2, "0")}.json`;
    writeJson(rel("data/intake/packets", name), { packet: name, note: `decision-model gate below ${gateT}${screenChoices.size ? ` or labelled ${[...screenChoices].join(", ")}` : ""}: the screener decides admission only`, affiliations: Object.fromEntries(forecasters.map((f) => [f.slug, f.affiliations])), statements: toScreen.slice(i, i + SCREEN_SIZE).map(view) });
    screenPackets.push(name);
  }
}
// seeded 20 percent sample of prefiltered rejects, minimum 50, for coder B only (not rebuilt under --new)
const rejects = onlyNew ? [] : rows.filter((r) => r.prefilter);
const rnd = mulberry32(20260913);
const shuffled = [...rejects].sort(() => rnd() - 0.5);
const sample = shuffled.slice(0, Math.max(50, Math.ceil(rejects.length * 0.2))).map(view);
if (!onlyNew) writeJson(rel("data/intake/packets", "sample-b.json"), { packet: "sample-b.json", note: "prefiltered rejects: coder B decides admission only", affiliations: Object.fromEntries(forecasters.map((f) => [f.slug, f.affiliations])), statements: sample });
// the registry as the coders need it to match a claim to an event: what each event is, one line per event, without
// the resolver's criterion, source and readings (a quarter of the full file, and every coder agent reads it)
const registryView = fs.existsSync(rel("data/registry/events.json")) ? readJson<Record<string, unknown>[]>(rel("data/registry/events.json")).map((e) => ({ id: e.id, template: e.template, area: e.area, asset: e.asset, entity: e.entity, title: e.title, proposition: e.proposition })) : [];
fs.writeFileSync(rel("data/intake/packets", "registry-view.json"), "[\n" + registryView.map((e) => JSON.stringify(e)).join(",\n") + "\n]\n");
appendAudit({ script: "build-coding-packets", to_code: toCode.length, packets: packets.length, reject_sample: sample.length, rejects: rejects.length, ...(gateOn ? { gate_threshold: gateT, screen_choices: [...screenChoices], to_screen: toScreen.length, screen_packets: screenPackets.length } : {}) });
console.log(`coding packets: ${packets.length} (${toCode.length} statements), reject sample ${sample.length} of ${rejects.length}${gateOn ? `; gate ${gateT}: ${screenPackets.length} screen packets (${toScreen.length} statements)` : ""}`);
