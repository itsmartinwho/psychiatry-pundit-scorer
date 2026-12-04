// Finder packets for a social channel (LinkedIn, X): the posts collected in data/raw/social/<forecaster>/<channel>.json,
// oldest first, in the same Markdown shape as the Substack packets, so prompts/extract.md applies unchanged
// (the "slug" of a post is its id). Posts a previous packet index already lists are left out.
//   tsx scripts/build-social-packets.ts --forecaster <slug> --channel <x|linkedin> --prefix <name>
//     --gate [t]      skip posts whose gate score (pipeline/gate.ts social) is below t (default: social.threshold in
//                     pipeline/gate-config.json); a seeded audit_share of the skipped posts is still packed
//     --since DATE    only posts on or after this date
//     --mark-read     write the index only: record that these posts were already read (by a sweep agent)
import fs from "node:fs";
import { rel, readJson, writeJson, argAfter, appendAudit, forecasterSlugs, socialDocs, socialGatePath } from "./pipeline/common";

const forecaster = argAfter("--forecaster"), channel = argAfter("--channel"), prefix = argAfter("--prefix");
if (!forecasterSlugs().includes(forecaster) || !channel || !prefix) { console.error("usage: build-social-packets.ts --forecaster <slug> --channel <x|linkedin> --prefix <name> [--gate [t]] [--since DATE] [--mark-read]"); process.exit(2); }
const WORDS = 12000, MAX_POSTS = 120;
const since = argAfter("--since");
const markRead = process.argv.includes("--mark-read");
const gateOn = process.argv.includes("--gate");
const cfg = readJson<{ version: string; audit_share: number; social: { threshold: number } }>(rel("scripts/pipeline/gate-config.json"));
const gateT = gateOn ? (/^[0-9.]+$/.test(argAfter("--gate")) ? Number(argAfter("--gate")) : cfg.social.threshold) : 0;
const scores: Record<string, number> = gateOn && fs.existsSync(rel(socialGatePath(forecaster, channel))) ? readJson<{ scores: Record<string, number> }>(rel(socialGatePath(forecaster, channel))).scores : {};
const auditPick = (id: string): boolean => { let h = 2166136261; for (const ch of id) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return ((h >>> 0) % 1000) / 1000 < cfg.audit_share; };
const dir = rel("data/raw/packets");
fs.mkdirSync(dir, { recursive: true });
const name = readJson<{ slug: string; name: string }[]>(rel("data/forecasters.json")).find((f) => f.slug === forecaster)?.name ?? forecaster;
// posts already read or skipped in an earlier round of this channel
const done = new Set<string>();
for (const f of fs.readdirSync(dir).filter((x) => x.startsWith(`${forecaster}-${channel}-`) && !x.startsWith(`${prefix}-`))) {
  if (f.endsWith("-index.json")) for (const p of readJson<{ posts: { slug: string }[] }[]>(rel("data/raw/packets", f))) for (const x of p.posts) done.add(x.slug);
  if (f.endsWith("-gate.json")) for (const s of readJson<{ skipped: string[] }>(rel("data/raw/packets", f)).skipped ?? []) done.add(s);
}
if (!prefix.startsWith(`${forecaster}-${channel}-`)) { console.error(`the prefix must start with ${forecaster}-${channel}- so later rounds can tell which posts were read`); process.exit(2); }
const skipped: string[] = [], audit: string[] = [];
const docs = socialDocs(forecaster, channel)
  .filter((d) => d.text.trim() && !done.has(d.id) && (!since || d.date >= since))
  .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1))
  .filter((d) => {
    if (markRead || !gateOn || !(d.id in scores) || scores[d.id] >= gateT) return true;
    if (auditPick(d.id)) { audit.push(d.id); return true; }
    skipped.push(d.id); return false;
  });
for (const f of fs.readdirSync(dir)) if (f.startsWith(`${prefix}-`)) fs.rmSync(rel("data/raw/packets", f));
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
const chunks: (typeof docs)[] = [];
let cur: typeof docs = [], curWords = 0;
for (const d of docs) { const w = words(d.text); if (cur.length && (curWords + w > WORDS || cur.length >= MAX_POSTS)) { chunks.push(cur); cur = []; curWords = 0; } cur.push(d); curWords += w; }
if (cur.length) chunks.push(cur);
const index = chunks.map((chunk, c) => {
  const file = `${prefix}-${String(c + 1).padStart(2, "0")}.md`;
  if (!markRead) {
    const lines = [`# Packet ${file} · ${chunk.length} ${channel} posts by ${name} · ${channel === "x" ? "X" : channel}`, ""];
    chunk.forEach((d, k) => lines.push(`\n\n======== POST ${k + 1} of ${chunk.length} ========`, `slug: ${d.id}`, `date: ${d.date}`, `title: ${(d.title ?? "").slice(0, 160)}`, `type: ${channel}${d.reply ? " reply" : ""}`, `url: ${d.url}`, `words: ${words(d.text)}`, `---- text ----`, d.text.trim(), `---- end ----`));
    fs.writeFileSync(rel("data/raw/packets", file), lines.join("\n"));
  }
  return { packet: file, posts: chunk.map((d) => ({ slug: d.id, date: d.date, words: words(d.text) })) };
});
writeJson(rel("data/raw/packets", `${prefix}-index.json`), index);
if (gateOn && !markRead) writeJson(rel("data/raw/packets", `${prefix}-gate.json`), { gate_version: cfg.version, threshold: gateT, skipped, audit_sample: audit });
appendAudit({ script: "build-social-packets", forecaster, channel, prefix, posts: docs.length, packets: markRead ? 0 : index.length, mark_read: markRead, ...(gateOn ? { gate_threshold: gateT, skipped: skipped.length, audit_sample: audit.length } : {}) });
console.log(markRead ? `${forecaster}/${channel}: ${docs.length} posts recorded as read (${prefix}-index.json)` : `${forecaster}/${channel}: ${index.length} packets, ${docs.length} posts, ${docs.reduce((s, d) => s + words(d.text), 0)} words${gateOn ? `; gate ${gateT}: ${skipped.length} skipped, ${audit.length} low-scoring kept as the audit sample` : ""}`);
