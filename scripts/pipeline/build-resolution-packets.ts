// Resolution packets: registry events in packets of N, each with the ground-truth timeline entries whose entity or
// text mentions the event's asset. The resolver never sees items, p or an earlier outcome.
//   tsx scripts/pipeline/build-resolution-packets.ts [N]                 every event (release build)
//   ... --missing                    only events with no outcome yet
//   ... --ids E-0028,E-0033          also these events (re-resolution: the ids `watch-outcomes.ts` prints)
//   ... --prefix resolve-6           packet and output file prefix for this round (default resolve); only packets
//                                    with this prefix are replaced
//   ... --today YYYY-MM-DD           the as_of date written into the packet (default: the system date)
import fs from "node:fs";
import { rel, readJson, writeJson, appendAudit, norm, argAfter, today } from "./common";
const SIZE = Number(/^\d+$/.test(process.argv[2] ?? "") ? process.argv[2] : 8);
const missing = process.argv.includes("--missing");
const ids = new Set(argAfter("--ids").split(/[,\s]+/).filter(Boolean));
const prefix = argAfter("--prefix", "resolve");
const asOf = today();
type Ev = { id: string; template: string; area: string; asset: string; entity: string; title: string; proposition: string; criterion: string; resolution_source: { name: string; url?: string }; quantity: unknown; readings: string[] };
const registry = readJson<Ev[]>(rel("data/registry/events.json"));
const timeline = readJson<{ id: string; date: string; area: string; entity: string; event: string; source_url: string; source_org: string; key_number?: string }[]>(rel("data/registry/timeline.json"));
const outcomes = fs.existsSync(rel("data/registry/outcomes.json")) ? new Set(readJson<{ event_id: string }[]>(rel("data/registry/outcomes.json")).map((o) => o.event_id)) : new Set<string>();
for (const id of ids) if (!registry.some((e) => e.id === id)) { console.error(`--ids: ${id} is not in the registry`); process.exit(2); }
const events = registry.filter((e) => (!missing && !ids.size) || (missing && !outcomes.has(e.id)) || ids.has(e.id));
const dir = rel("data/registry/packets");
fs.mkdirSync(dir, { recursive: true });
for (const f of fs.readdirSync(dir)) if (new RegExp(`^${prefix}-\\d+\\.json$`).test(f)) fs.rmSync(rel("data/registry/packets", f));
const words = (s: string) => norm(s).split(/[^a-z0-9]+/).filter((w) => w.length > 3);
let n = 0;
for (let i = 0; i < events.length; i += SIZE) {
  const chunk = events.slice(i, i + SIZE).map((e) => {
    const keys = new Set([...words(e.asset), ...words(e.entity)]);
    const related = timeline.filter((t) => { const tw = norm(`${t.entity} ${t.event}`); return [...keys].some((k) => tw.includes(k)); }).slice(0, 12);
    return { ...e, related_timeline: related.map((t) => ({ id: t.id, date: t.date, entity: t.entity, event: t.event, source_url: t.source_url, source_org: t.source_org, key_number: t.key_number })) };
  });
  n++;
  const name = `${prefix}-${String(n).padStart(2, "0")}.json`;
  writeJson(rel("data/registry/packets", name), { packet: name, as_of: asOf, events: chunk });
}
appendAudit({ script: "build-resolution-packets", prefix, as_of: asOf, events: events.length, re_resolve: [...ids].sort(), packets: n });
console.log(`resolution packets: ${n} (${events.length} events${ids.size ? `, ${[...ids].filter((id) => outcomes.has(id)).length} of them re-resolutions` : ""}), prefix ${prefix}, as of ${asOf}`);
