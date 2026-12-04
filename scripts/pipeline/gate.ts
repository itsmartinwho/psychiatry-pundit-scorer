// Decision-model gate (TypeSafe Jev): a cheap first pass that scores how likely a post or a census statement is to
// hold an admissible forecast. It never admits or rejects anything by itself. Its scores let two later steps skip
// work that the committed labels show to be wasted:
//   posts       -> data/raw/gate-posts.json   read by `build-packets.ts --gate` (the finder skips low-scoring posts,
//                                              except a seeded audit sample it still reads)
//   statements  -> data/intake/gate.json      read by `build-coding-packets.ts --gate` (low-scoring statements go to a
//                                              single admission-only screener instead of two full coders)
//   social      -> data/raw/gate-<channel>-<forecaster>.json   read by `build-social-packets.ts --gate` (the same
//                                              post question on LinkedIn or X posts, with its own lower threshold)
// Questions, model and thresholds live in gate-config.json; scripts/experiments/*gate-eval.py measure them.
//
//   TYPESAFE_API_KEY=... tsx scripts/pipeline/gate.ts posts [--all] [--forecaster <slug>]
//   TYPESAFE_API_KEY=... tsx scripts/pipeline/gate.ts statements [--all] [--ids owen-0070,owen-0001]
//   TYPESAFE_API_KEY=... tsx scripts/pipeline/gate.ts social --forecaster <slug> --channel <x|linkedin> [--all]
// Without --all, only posts or statements that have no score yet (and, for statements, no coder-A record) are scored.
import fs from "node:fs";
import { rel, readJson, writeJson, appendAudit, forecasterSlugs, corpus, argAfter, socialDocs, socialGatePath } from "./common";

type Config = {
  version: string; model: string; endpoint: string; admit_text: string; audit_share: number;
  statement: { threshold: number; gate_instructions: string; reason_instructions: string };
  post: { threshold: number; max_chars: number; instructions: string };
  social: { threshold: number };
};
export const gateConfig = (): Config => readJson<Config>(rel("scripts/pipeline/gate-config.json"));

function apiKey(): string {
  if (process.env.TYPESAFE_API_KEY) return process.env.TYPESAFE_API_KEY;
  const envFile = process.env.TYPESAFE_ENV;
  if (envFile && fs.existsSync(envFile)) for (const line of fs.readFileSync(envFile, "utf8").split("\n")) { const m = /^TYPESAFE_API_KEY=(.+)$/.exec(line.trim()); if (m) return m[1]; }
  throw new Error("Set TYPESAFE_API_KEY (or TYPESAFE_ENV to a dotenv file that holds it).");
}

type Answers = Record<string, { noul?: number; choice?: string; confidence?: number; probabilities?: Record<string, number> }>;
async function ask(cfg: Config, key: string, state: unknown, questions: unknown): Promise<Answers> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await fetch(cfg.endpoint, { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ state, model: cfg.model, questions }) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return ((await res.json()) as { answers: Answers }).answers;
    } catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
}
async function pool<T, R>(items: T[], size: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } }));
  return out;
}

async function posts(cfg: Config, all: boolean) {
  const cp = corpus(argAfter("--forecaster") || undefined);
  const file = rel(cp.gate);
  const prev = fs.existsSync(file) ? readJson<{ scores: Record<string, number> }>(file).scores : {};
  const areas = readJson(rel("data/areas.json"));
  const archive = readJson<{ slug: string; title: string; post_date: string; type: string }[]>(rel(cp.archive));
  const todo: { slug: string; state: Record<string, unknown> }[] = [];
  let noText = 0;
  for (const row of archive) {
    if (row.type === "restack" || (!all && row.slug in prev)) continue;
    const f = cp.postDirs.map((d) => rel(d, `${row.slug}.json`)).find((p) => fs.existsSync(p));
    const text = f ? (readJson<{ text?: string }>(f).text ?? "").trim() : "";
    if (!text) { noText++; continue; }
    todo.push({ slug: row.slug, state: { title: row.title, post_date: row.post_date.slice(0, 10), text: text.slice(0, cfg.post.max_chars), area_definitions: areas } });
  }
  const key = todo.length ? apiKey() : "";
  const q = { has_forecast: { type: "noul", instructions: cfg.post.instructions } };
  const scored = await pool(todo, 12, async (t) => ({ slug: t.slug, score: (await ask(cfg, key, t.state, q)).has_forecast.noul ?? 0 }));
  const scores = { ...prev };
  for (const s of scored) scores[s.slug] = Math.round(s.score * 1e4) / 1e4;
  writeJson(file, { gate_version: cfg.version, model: cfg.model, threshold: cfg.post.threshold, scores: Object.fromEntries(Object.entries(scores).sort(([a], [b]) => (a < b ? -1 : 1))) });
  const below = Object.values(scores).filter((v) => v < cfg.post.threshold).length;
  appendAudit({ script: "gate", mode: "posts", forecaster: cp.forecaster, gate_version: cfg.version, scored: scored.length, total: Object.keys(scores).length, below_threshold: below, no_text: noText });
  console.log(`gate posts: ${scored.length} scored now, ${Object.keys(scores).length} in file, ${below} below ${cfg.post.threshold}, ${noText} without local text`);
}

async function social(cfg: Config, all: boolean) {
  const forecaster = argAfter("--forecaster"), channel = argAfter("--channel");
  if (!forecasterSlugs().includes(forecaster) || !channel) throw new Error("usage: gate.ts social --forecaster <slug> --channel <x|linkedin> [--all]");
  const file = rel(socialGatePath(forecaster, channel));
  const prev = fs.existsSync(file) ? readJson<{ scores: Record<string, number> }>(file).scores : {};
  const areas = readJson(rel("data/areas.json"));
  const todo = socialDocs(forecaster, channel).filter((d) => d.text.trim() && (all || !(d.id in prev)));
  const key = todo.length ? apiKey() : "";
  const q = { has_forecast: { type: "noul", instructions: cfg.post.instructions } };
  const scored = await pool(todo, 12, async (d) => ({ id: d.id, score: (await ask(cfg, key, { title: d.title ?? "", post_date: d.date, text: d.text.slice(0, cfg.post.max_chars), area_definitions: areas }, q)).has_forecast.noul ?? 0 }));
  const scores = { ...prev };
  for (const s of scored) scores[s.id] = Math.round(s.score * 1e4) / 1e4;
  writeJson(file, { gate_version: cfg.version, model: cfg.model, threshold: cfg.social.threshold, scores: Object.fromEntries(Object.entries(scores).sort(([a], [b]) => (a < b ? -1 : 1))) });
  const below = Object.values(scores).filter((v) => v < cfg.social.threshold).length;
  appendAudit({ script: "gate", mode: "social", forecaster, channel, gate_version: cfg.version, scored: scored.length, total: Object.keys(scores).length, below_threshold: below });
  console.log(`gate ${forecaster}/${channel}: ${scored.length} scored now, ${Object.keys(scores).length} in file, ${below} below ${cfg.social.threshold}`);
}

async function statements(cfg: Config, all: boolean, ids: Set<string> | null) {
  const file = rel("data/intake/gate.json");
  type Score = { gate: number; p_admit: number; choice: string };
  const prev = fs.existsSync(file) ? readJson<{ scores: Record<string, Score> }>(file).scores : {};
  const areas = readJson(rel("data/areas.json"));
  const reasons = readJson<{ not_admitted: { code: string; label: string; test: string }[] }>(rel("data/rules/reason-codes.json"));
  const forecasters = new Map(readJson<{ slug: string; name: string; affiliations: { entity: string; role?: string; aliases?: string[] }[] }[]>(rel("data/forecasters.json")).map((f) => [f.slug, f]));
  const criteria: Record<string, string> = { ADMIT: cfg.admit_text };
  for (const r of reasons.not_admitted) if (r.code !== "DUPLICATE" && r.code !== "PARAPHRASE") criteria[r.code] = `${r.label}: ${r.test}`;
  const coded = new Set<string>();
  const codedDir = rel("data/intake/coded");
  if (fs.existsSync(codedDir)) for (const f of fs.readdirSync(codedDir).filter((x) => x.startsWith("coder-a-") && x.endsWith(".json"))) for (const r of readJson<{ records: { id: string }[] }>(rel("data/intake/coded", f)).records ?? []) coded.add(r.id.replace(/-[ab]$/, ""));
  type Row = { id: string; forecaster: string; statement_date: string; quote: string; context?: string; source: { title?: string }; prefilter: unknown };
  const rows: Row[] = [];
  for (const f of forecasterSlugs()) { const p = rel(`data/census/${f}.json`); if (fs.existsSync(p)) rows.push(...readJson<Row[]>(p)); }
  const todo = rows.filter((r) => (ids ? ids.has(r.id) : !r.prefilter && (all || (!(r.id in prev) && !coded.has(r.id)))));
  const key = todo.length ? apiKey() : "";
  const questions = {
    gate: { type: "noul", instructions: cfg.statement.gate_instructions },
    reason: { type: "choice", instructions: cfg.statement.reason_instructions, criteria },
  };
  const scored = await pool(todo, 12, async (r) => {
    const f = forecasters.get(r.forecaster);
    const state = {
      forecaster: f?.name ?? r.forecaster,
      affiliations: (f?.affiliations ?? []).map((a) => ({ entity: a.entity, role: a.role ?? null, aliases: a.aliases ?? [] })),
      statement_date: r.statement_date, quote: r.quote, context: r.context ?? null, source_title: r.source.title ?? null,
      area_definitions: areas, admission_rule: cfg.admit_text,
    };
    const a = await ask(cfg, key, state, questions);
    return { id: r.id, score: { gate: Math.round((a.gate.noul ?? 0) * 1e4) / 1e4, p_admit: Math.round((a.reason.probabilities?.ADMIT ?? 0) * 1e4) / 1e4, choice: a.reason.choice ?? "" } };
  });
  if (ids) { for (const s of scored) console.log(s.id, JSON.stringify(s.score)); return; }
  const scores = { ...prev };
  for (const s of scored) scores[s.id] = s.score;
  writeJson(file, { gate_version: cfg.version, model: cfg.model, threshold: cfg.statement.threshold, scores: Object.fromEntries(Object.entries(scores).sort(([a], [b]) => (a < b ? -1 : 1))) });
  const below = Object.values(scores).filter((v) => v.gate < cfg.statement.threshold).length;
  appendAudit({ script: "gate", mode: "statements", gate_version: cfg.version, scored: scored.length, total: Object.keys(scores).length, below_threshold: below });
  console.log(`gate statements: ${scored.length} scored now, ${Object.keys(scores).length} in file, ${below} below ${cfg.statement.threshold}`);
}

if (require.main === module) {
  const mode = process.argv[2];
  const all = process.argv.includes("--all");
  const idsArg = process.argv.indexOf("--ids");
  const ids = idsArg >= 0 ? new Set(process.argv[idsArg + 1].split(",")) : null;
  const cfg = gateConfig();
  const run = mode === "posts" ? posts(cfg, all) : mode === "social" ? social(cfg, all) : mode === "statements" ? statements(cfg, all, ids) : Promise.reject(new Error("usage: gate.ts posts|social|statements [--all] [--ids a,b]"));
  run.catch((e) => { console.error(e.message ?? e); process.exit(1); });
}
