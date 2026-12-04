// Merge resolver outputs (data/registry/resolved/*.json) into data/registry/outcomes.json, validated by the schema.
//   tsx scripts/pipeline/apply-outcomes.ts                         replay every resolver file (release build; stamps
//                                                                  2026-09-13 and must be followed by apply-rechecks)
//   tsx scripts/pipeline/apply-outcomes.ts --only resolve-6 [--today YYYY-MM-DD]
//       a round: apply only the files resolve-6-NN.json on top of the recorded outcomes, stamped with the round
//       date. An event that already has an outcome gets the new one as the next version; the replaced record goes
//       to the audit log, and its earlier recheck is stale (build-recheck-packets.ts picks it up again).
import fs from "node:fs";
import { rel, readJson, writeJson, appendAudit, argAfter, today } from "./common";
import { Outcome } from "../../lib/data/schema";
const only = argAfter("--only");
const stamp = only ? today() : "2026-09-13";
const dir = rel("data/registry/resolved");
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json") && (!only || new RegExp(`^${only}-\\d+\\.json$`).test(f))).sort() : [];
if (only && !files.length) { console.error(`no resolver output data/registry/resolved/${only}-NN.json`); process.exit(1); }
const existing = fs.existsSync(rel("data/registry/outcomes.json")) ? readJson<Record<string, unknown>[]>(rel("data/registry/outcomes.json")) : [];
const known = new Set(readJson<{ id: string }[]>(rel("data/registry/events.json")).map((e) => e.id));
const byId = new Map(existing.map((o) => [String(o.event_id), o]));
let ok = 0, bad = 0, replaced = 0, flipped = 0;
for (const f of files) {
  const out = readJson<{ resolver?: string; outcomes: Record<string, unknown>[] }>(rel("data/registry/resolved", f));
  for (const o of out.outcomes ?? []) {
    const prev = only ? byId.get(String(o.event_id)) : undefined;
    const rec = { ...o, resolver: o.resolver ?? out.resolver ?? "R1", resolved_at: o.resolved_at ?? stamp, version: prev ? Number(prev.version ?? 1) + 1 : o.version ?? 1, realized_value: o.realized_value ?? null, date: o.date ?? null, evidence: (o.evidence as unknown[]) ?? [] };
    for (const e of rec.evidence as Record<string, unknown>[]) if (!e.accessed) e.accessed = stamp;
    const parsed = Outcome.safeParse(rec);
    if (!parsed.success) { bad++; console.error(`${f} ${o.event_id}: ${parsed.error.issues.map((i) => i.path.join(".") + " " + i.message).join("; ")}`); continue; }
    if (!known.has(parsed.data.event_id)) { bad++; console.error(`${f} ${o.event_id}: not in the registry`); continue; }
    if (prev) {
      replaced++;
      if (prev.state !== parsed.data.state || prev.date !== parsed.data.date) { flipped++; console.log(`  ${parsed.data.event_id}: ${String(prev.state)}${prev.date ? " " + String(prev.date) : ""} -> ${parsed.data.state}${parsed.data.date ? " " + parsed.data.date : ""}`); }
      appendAudit({ script: "apply-outcomes", re_resolved: parsed.data.event_id, previous: prev });
    }
    byId.set(parsed.data.event_id, parsed.data);
    ok++;
  }
}
const all = [...byId.values()].sort((a, b) => (String(a.event_id) < String(b.event_id) ? -1 : 1));
writeJson(rel("data/registry/outcomes.json"), all);
appendAudit({ script: "apply-outcomes", only: only || null, stamp, files: files.length, applied: ok, rejected: bad, re_resolved: replaced, state_or_date_changed: flipped, total: all.length });
console.log(`outcomes: ${all.length} total (${ok} applied, ${bad} rejected${only ? `, ${replaced} re-resolved, ${flipped} with a new state or date` : ""})`);
if (bad) process.exit(1);
