// Merge rechecker outputs into data/registry/rechecks.json and apply overturns as new outcome versions (old version kept in the audit log).
//   tsx scripts/pipeline/apply-rechecks.ts                          replay every recheck file after a full
//                                                                   apply-outcomes.ts replay (release build)
//   tsx scripts/pipeline/apply-rechecks.ts --only recheck-6 [--today YYYY-MM-DD]
//       a round: apply only recheck-6-NN.json on top of the recorded outcomes and rechecks, stamped with the round
//       date. A new recheck replaces the earlier one for the same event. Never replay every file on top of
//       outcomes that already carry their overturns: each overturn would be applied twice.
import fs from "node:fs";
import { rel, readJson, writeJson, appendAudit, argAfter, today } from "./common";
import { Outcome, Recheck } from "../../lib/data/schema";
const dir = rel("data/registry/rechecked");
const only = argAfter("--only");
const stamp = only ? today() : "2026-09-13";
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json") && (!only || new RegExp(`^${only}-\\d+\\.json$`).test(f))).sort() : [];
if (only && !files.length) { console.error(`no recheck output data/registry/rechecked/${only}-NN.json`); process.exit(1); }
const outcomes = readJson<Record<string, unknown>[]>(rel("data/registry/outcomes.json"));
const byId = new Map(outcomes.map((o) => [String(o.event_id), o]));
const rechecks: { event_id: string }[] = [];
let upheld = 0, overturned = 0, escalated = 0, bad = 0;
for (const f of files) {
  const out = readJson<{ rechecker?: string; rechecks: Record<string, unknown>[] }>(rel("data/registry/rechecked", f));
  for (const r of out.rechecks ?? []) {
    const rec = { event_id: r.event_id, challenged: r.challenged, argument: String(r.argument ?? "").slice(0, 1200), verdict: r.verdict, applied: false, rechecker: r.rechecker ?? out.rechecker ?? "X1", rechecked_at: stamp };
    const parsed = Recheck.safeParse(rec);
    if (!parsed.success) { bad++; console.error(`${f} ${r.event_id}: ${parsed.error.issues.map((i) => i.path.join(".") + " " + i.message).join("; ")}`); continue; }
    const cur = byId.get(String(r.event_id));
    if (parsed.data.verdict === "overturned" && cur && r.corrected && typeof r.corrected === "object") {
      const c = r.corrected as Record<string, unknown>;
      // already applied by an earlier run of this file: the outcome carries the corrected state and date
      if (only && cur.state === (c.state ?? cur.state) && (cur.date ?? null) === (c.date ?? null) && String(cur.resolver).endsWith(`+${rec.rechecker}`)) { parsed.data.applied = true; overturned++; rechecks.push(parsed.data); continue; }
      const next = { ...cur, state: c.state ?? cur.state, date: c.date ?? null, evidence: [...((c.evidence as unknown[]) ?? []), ...((cur.evidence as unknown[]) ?? [])], note: ((base: string, suffix: string) => `${base.slice(0, Math.max(0, 900 - suffix.length))}${suffix}`)(String(cur.note), ` | overturned on recheck: ${String(r.argument).slice(0, 240)}`), version: Number(cur.version ?? 1) + 1, resolver: `${String(cur.resolver)}+${rec.rechecker}`,
        // in a round the rechecker looked on the round date, so a corrected outcome is checked through that date
        ...(only && String(cur.checked_through ?? "") < stamp ? { checked_through: stamp, resolved_at: stamp } : {}) };
      for (const e of next.evidence as Record<string, unknown>[]) if (!e.accessed) e.accessed = stamp;
      const ok = Outcome.safeParse(next);
      if (ok.success) { appendAudit({ script: "apply-rechecks", overturned: r.event_id, previous: cur }); byId.set(String(r.event_id), ok.data); parsed.data.applied = true; overturned++; }
      else { console.error(`${r.event_id}: corrected outcome fails schema: ${ok.error.issues.map((i) => i.path.join(".") + " " + i.message).join("; ")}`); escalated++; parsed.data.verdict = "escalated"; }
    } else if (parsed.data.verdict === "overturned") { escalated++; parsed.data.verdict = "escalated"; }
    else if (parsed.data.verdict === "upheld") upheld++; else escalated++;
    rechecks.push(parsed.data);
  }
}
const fresh = new Set(rechecks.map((r) => r.event_id));
const kept = only && fs.existsSync(rel("data/registry/rechecks.json")) ? readJson<{ event_id: string }[]>(rel("data/registry/rechecks.json")).filter((r) => !fresh.has(r.event_id)) : [];
writeJson(rel("data/registry/rechecks.json"), [...kept, ...rechecks]);
writeJson(rel("data/registry/outcomes.json"), [...byId.values()].sort((a, b) => (String(a.event_id) < String(b.event_id) ? -1 : 1)));
appendAudit({ script: "apply-rechecks", only: only || null, stamp, files: files.length, upheld, overturned, escalated, rejected: bad });
console.log(`rechecks: ${kept.length + rechecks.length} recorded, ${rechecks.length} applied now (upheld ${upheld}, overturned ${overturned}, escalated ${escalated}, rejected ${bad})`);
