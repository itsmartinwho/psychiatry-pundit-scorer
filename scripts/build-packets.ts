// Census packets for the extraction agents: N posts per Markdown file, oldest first, with a JSON index.
// Reads free bodies (data/raw/posts) and paid bodies (data/raw/paid, complete only). Restacks are excluded.
//   --forecaster SLUG   another forecaster's Substack corpus (paths from data/sources.json); packets get the
//                       prefix <slug>-extract unless --prefix names one
//   --since YYYY-MM-DD  only posts on or after this date (an increment after a release)
//   --prefix NAME       packet file prefix (default extract, extract-free or extract-paid); use a new one for an
//                       increment so the release's packets and index stay in place
//   --gate [t]          skip posts whose decision-model score (data/raw/gate-posts.json, from pipeline/gate.ts posts)
//                       is below t (default: the calibrated threshold in pipeline/gate-config.json). A seeded share
//                       of the skipped posts (audit_share) is still packed, so the finder measures what the gate
//                       would have lost. Posts with no score are always packed.
import fs from "node:fs";
import path from "node:path";
import { corpus } from "./pipeline/common";
const ROOT = path.resolve(__dirname, "..");
const flag = (name: string): string | undefined => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] ?? "" : undefined; };
const WORDS = Number(/^\d+$/.test(process.argv[2] ?? "") ? process.argv[2] : 15000);
const MAX_POSTS = 15;
const only = process.argv.includes("--paid") ? "paid" : process.argv.includes("--free") ? "free" : "all";
const cp = corpus(flag("--forecaster") || undefined);
const prefix = flag("--prefix") || (only === "all" ? cp.packetPrefix : `${cp.packetPrefix}-${only}`);
const since = flag("--since") ?? "";
const gateOn = process.argv.includes("--gate");
const gateCfg = gateOn ? JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/pipeline/gate-config.json"), "utf8")) : null;
const gateT = gateOn ? (/^[0-9.]+$/.test(flag("--gate") ?? "") ? Number(flag("--gate")) : gateCfg.post.threshold) : 0;
const gateFile = path.join(ROOT, cp.gate);
const gateScores: Record<string, number> = gateOn && fs.existsSync(gateFile) ? JSON.parse(fs.readFileSync(gateFile, "utf8")).scores : {};
// deterministic audit pick: a hash of the slug, so the same post is in or out on every run
const auditPick = (slug: string): boolean => { let h = 2166136261; for (const ch of slug) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return ((h >>> 0) % 1000) / 1000 < (gateCfg?.audit_share ?? 0); };
const gateSkipped: string[] = [], gateAudit: string[] = [];
type Row = { slug: string; audience: string; type: string; post_date: string; title: string; wordcount: number | null; canonical_url: string };
const archive: Row[] = JSON.parse(fs.readFileSync(path.join(ROOT, cp.archive), "utf8"));
const read = (dir: string, slug: string) => { const f = path.join(ROOT, dir, `${slug}.json`); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null; };
const posts = archive
  .filter((r) => r.type !== "restack")
  .sort((a, b) => (a.post_date < b.post_date ? -1 : 1))
  .map((r) => ({ row: r, rec: cp.postDirs.map((d) => read(d, r.slug)).find(Boolean) ?? null }))
  .filter((p) => p.rec && p.rec.text && p.rec.text.trim().length > 0 && (p.row.audience === "everyone" || p.rec.complete !== false))
  .filter((p) => only === "all" || (only === "free" ? p.row.audience === "everyone" : p.row.audience !== "everyone"))
  .filter((p) => !since || p.row.post_date.slice(0, 10) >= since)
  .filter((p) => {
    if (!gateOn || !(p.row.slug in gateScores) || gateScores[p.row.slug] >= gateT) return true;
    if (auditPick(p.row.slug)) { gateAudit.push(p.row.slug); return true; }
    gateSkipped.push(p.row.slug); return false;
  });
const dir = path.join(ROOT, "data/raw/packets");
fs.mkdirSync(dir, { recursive: true });
for (const f of fs.readdirSync(dir)) if (f.startsWith(prefix + "-") || f === `${prefix}-index.json`) fs.rmSync(path.join(dir, f));
const index: { packet: string; posts: { slug: string; date: string; words: number }[] }[] = [];
const chunks: typeof posts[] = [];
let cur: typeof posts = [], curWords = 0;
for (const p of posts) {
  const w = p.rec.text_words ?? 0;
  if (cur.length > 0 && (curWords + w > WORDS || cur.length >= MAX_POSTS)) { chunks.push(cur); cur = []; curWords = 0; }
  cur.push(p); curWords += w;
}
if (cur.length) chunks.push(cur);
for (let c = 0; c < chunks.length; c++) {
  const chunk = chunks[c];
  const name = `${prefix}-${String(c + 1).padStart(2, "0")}.md`;
  const lines: string[] = [`# Packet ${name} · ${chunk.length} posts by ${cp.name} · ${cp.publication}`, ""];
  chunk.forEach((p, k) => {
    lines.push(`\n\n======== POST ${k + 1} of ${chunk.length} ========`);
    lines.push(`slug: ${p.row.slug}`);
    lines.push(`date: ${p.row.post_date.slice(0, 10)}`);
    lines.push(`title: ${p.row.title}`);
    lines.push(`audience: ${p.row.audience}`);
    lines.push(`type: ${p.row.type}`);
    lines.push(`url: https://${cp.host}/p/${p.row.slug}`);
    lines.push(`words: ${p.rec.text_words ?? ""}`);
    lines.push(`---- text ----`);
    lines.push(String(p.rec.text).trim());
    lines.push(`---- end ----`);
  });
  fs.writeFileSync(path.join(dir, name), lines.join("\n"));
  index.push({ packet: name, posts: chunk.map((p) => ({ slug: p.row.slug, date: p.row.post_date.slice(0, 10), words: p.rec.text_words ?? 0 })) });
}
fs.writeFileSync(path.join(dir, `${prefix}-index.json`), JSON.stringify(index, null, 1));
if (gateOn) {
  fs.writeFileSync(path.join(dir, `${prefix}-gate.json`), JSON.stringify({ gate_version: gateCfg.version, threshold: gateT, skipped: gateSkipped, audit_sample: gateAudit }, null, 1));
  console.log(`gate ${gateT}: ${gateSkipped.length} posts skipped, ${gateAudit.length} low-scoring posts kept as the audit sample`);
}
console.log(`packets: ${index.length} files, ${posts.length} posts, ${posts.reduce((s, p) => s + (p.rec.text_words ?? 0), 0)} words`);
