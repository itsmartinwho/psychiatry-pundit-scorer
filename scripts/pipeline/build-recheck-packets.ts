// Recheck packets: recorded outcomes with their registry events, for the adversarial pass. An outcome is skipped
// when a recheck already covers its current version (a recheck older than the outcome's resolved_at is stale).
//   tsx scripts/pipeline/build-recheck-packets.ts [N]        every outcome not yet rechecked
//   ... --occurred     only outcomes recorded as occurred
//   ... --scored       only outcomes that move a score today: an item on the event has passed its check date.
//                      This includes not_occurred outcomes, where a missed event is the error to look for.
//   ... --ids E-0001,E-0002   only these events
//   ... --prefix recheck-6    packet and output file prefix for this round (default recheck)
import fs from "node:fs";
import { rel, readJson, writeJson, appendAudit, argAfter } from "./common";
const SIZE = Number(/^\d+$/.test(process.argv[2] ?? "") ? process.argv[2] : 10);
const registry = new Map(readJson<{ id: string }[]>(rel("data/registry/events.json")).map((e) => [e.id, e]));
const onlyOccurred = process.argv.includes("--occurred");
const onlyScored = process.argv.includes("--scored");
const ids = new Set(argAfter("--ids").split(/[,\s]+/).filter(Boolean));
const prefix = argAfter("--prefix", "recheck");
const rechecked = new Map<string, string>();
if (fs.existsSync(rel("data/registry/rechecks.json"))) for (const r of readJson<{ event_id: string; rechecked_at: string }[]>(rel("data/registry/rechecks.json"))) if ((rechecked.get(r.event_id) ?? "") < r.rechecked_at) rechecked.set(r.event_id, r.rechecked_at);
const scoredEvents = new Set<string>();
if (onlyScored) for (const it of readJson<{ items: { event_id: string; state: string }[] }>(rel("data/generated/scores.json")).items) if (it.state === "true" || it.state === "false" || it.state === "known_true") scoredEvents.add(it.event_id);
const outcomes = readJson<{ event_id: string; state: string; resolved_at: string }[]>(rel("data/registry/outcomes.json")).filter((o) =>
  (!onlyOccurred || o.state === "occurred") && (!onlyScored || scoredEvents.has(o.event_id)) && (!ids.size || ids.has(o.event_id)) && !((rechecked.get(o.event_id) ?? "") >= o.resolved_at));
const dir = rel("data/registry/recheck-packets");
fs.mkdirSync(dir, { recursive: true });
for (const f of fs.readdirSync(dir)) if (new RegExp(`^${prefix}-\\d+\\.json$`).test(f)) fs.rmSync(rel("data/registry/recheck-packets", f));
let n = 0;
for (let i = 0; i < outcomes.length; i += SIZE) {
  n++;
  const name = `${prefix}-${String(n).padStart(2, "0")}.json`;
  writeJson(rel("data/registry/recheck-packets", name), { packet: name, cases: outcomes.slice(i, i + SIZE).map((o) => ({ event: registry.get(o.event_id), outcome: o })) });
}
appendAudit({ script: "build-recheck-packets", prefix, outcomes: outcomes.length, packets: n, occurred_only: onlyOccurred, scored_only: onlyScored });
console.log(`recheck packets: ${n} (${outcomes.length} outcomes), prefix ${prefix}`);
