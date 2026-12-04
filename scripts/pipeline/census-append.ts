// Census append: add the finder's statements for one increment to a forecaster's census, keeping every existing
// row and id. `census-merge.ts` rebuilds the release-1 census of the primary forecaster from scratch and renumbers
// it, so it must not be run again after a release; this script is the incremental path for Substack posts.
// Each quote is verified against the stored post text, clipped to 600 characters, and dropped when the census
// already holds it (same wording, one contains the other, or 80 percent token overlap inside the same post).
// New rows continue the numbering in date order. The finder's flags set the prefilter exactly as census-merge does.
//
//   tsx scripts/pipeline/census-append.ts <forecaster> --prefix <extraction file prefix> [--today YYYY-MM-DD]
//   reads data/statements/raw/<prefix>-NN.json (the finder outputs for packets <prefix>-NN.md)
//   --channel <x|linkedin>   the packets came from build-social-packets.ts: quotes are verified against
//                            data/raw/social/<forecaster>/<channel>.json and the row cites the post's own URL
import fs from "node:fs";
import { rel, readJson, writeJson, norm, rawPost, quoteVerifies, appendAudit, argAfter, corpus, today, forecasterSlugs, socialDocs } from "./common";

interface RawStatement { post_slug: string; quote: string; context?: string; sincere?: boolean; own_claim?: boolean; normative?: boolean; forward_looking?: boolean; area_guess?: string; horizon_text?: string; confidence_phrase?: string; entities?: string[]; note?: string }
interface Extraction { run?: string; packet?: string; posts?: { slug: string; read?: boolean }[]; statements?: RawStatement[] }
type Row = { id: string; forecaster: string; statement_date: string; quote: string; context?: string; source: { url: string; title: string; type: string; post_slug?: string; audience?: string; accessed?: string }; extraction: Record<string, unknown>; finder: { horizon_text: string; confidence_phrase: string; entities: string[]; runs: string[] }; prefilter: { code: string } | null };

const slug = process.argv[2];
const prefix = argAfter("--prefix");
if (!slug || !forecasterSlugs().includes(slug) || !prefix) { console.error("usage: census-append.ts <forecaster> --prefix <extraction file prefix> [--today YYYY-MM-DD]"); process.exit(2); }
if (prefix === "extract" || prefix.startsWith("extract-")) { console.error("the prefix extract- belongs to the release-1 census (census-merge.ts); name the increment differently"); process.exit(2); }
const cp = corpus(slug);
const channel = argAfter("--channel");
const social = new Map(channel ? socialDocs(slug, channel).map((d) => [d.id, d]) : []);
if (channel && !social.size) { console.error(`no posts in data/raw/social/${slug}/${channel}.json`); process.exit(1); }
const accessed = today();
const censusPath = rel(`data/census/${slug}.json`);
const census: Row[] = fs.existsSync(censusPath) ? readJson<Row[]>(censusPath) : [];
const dir = rel("data/statements/raw");
const files = fs.readdirSync(dir).filter((f) => f.startsWith(`${prefix}-`) && f.endsWith(".json")).sort();
if (!files.length) { console.error(`no finder output data/statements/raw/${prefix}-*.json`); process.exit(1); }

const typeOf = (t: string): string => (t === "podcast" ? "substack_podcast" : t === "video" ? "substack_video" : t === "thread" ? "substack_thread" : "substack_post");
const existing = census.map((r) => ({ slug: r.source.post_slug ?? "", q: norm(r.quote), row: r }));
const overlaps = (a: string, b: string): boolean => { const ta = new Set(a.split(" ")), tb = b.split(" "); return tb.filter((t) => ta.has(t)).length / Math.max(1, Math.min(ta.size, tb.length)) >= 0.8; };
const drafts: Omit<Row, "id">[] = [];
const postsRead = new Set<string>();
let unverified = 0, dupes = 0, noPost = 0;
for (const f of files) {
  const x = readJson<Extraction>(rel("data/statements/raw", f));
  const run = x.run ?? f.replace(/\.json$/, "");
  for (const p of x.posts ?? []) if (p.read !== false) postsRead.add(p.slug);
  for (const s of x.statements ?? []) {
    const doc = social.get(String(s.post_slug));
    const post = channel ? (doc ? { text: norm(doc.text), rec: { post_date: doc.date, title: doc.title || doc.text.slice(0, 120), type: channel, audience: "everyone" } } : null) : rawPost(s.post_slug, cp.postDirs);
    if (!post) { noPost++; continue; }
    const q = String(s.quote ?? "").trim().replace(/\s+/g, " ");
    if (q.length < 12 || !quoteVerifies(q, post.text)) { unverified++; console.warn(`unverified (${s.post_slug}): ${q.slice(0, 80)}`); continue; }
    const clipped = q.length > 600 ? q.slice(0, 597).replace(/\s+\S*$/, "") + "..." : q;
    const nq = norm(clipped);
    const hit = existing.find((e) => e.q === nq || e.q.includes(nq) || nq.includes(e.q) || (e.slug === s.post_slug && overlaps(e.q, nq)));
    if (hit) { dupes++; if (!hit.row.finder.runs.includes(run)) hit.row.finder.runs.push(run); continue; }
    const sincere = s.sincere !== false, own = s.own_claim !== false, normative = s.normative === true, forward = s.forward_looking !== false;
    const row: Omit<Row, "id"> = {
      forecaster: slug, statement_date: post.rec.post_date.slice(0, 10), quote: clipped, context: s.context?.slice(0, 600),
      source: doc ? { url: doc.url, title: post.rec.title.slice(0, 300), type: channel === "x" ? "tweet" : "own_post", accessed } : { url: `https://${cp.host}/p/${s.post_slug}`, title: post.rec.title.slice(0, 300), type: typeOf(post.rec.type), post_slug: s.post_slug, audience: post.rec.audience, ...(cp.primary ? {} : { accessed }) },
      extraction: { run, sincere, own_claim: own, normative, forward_looking: forward, area_guess: s.area_guess, note: s.note?.slice(0, 300) },
      finder: { horizon_text: s.horizon_text ?? "none", confidence_phrase: s.confidence_phrase ?? "none", entities: s.entities ?? [], runs: [run] },
      prefilter: !sincere ? { code: "SATIRE" } : !own ? { code: "THIRD_PARTY" } : normative ? { code: "NORMATIVE" } : !forward ? { code: "NOT_FORECAST" } : null,
    };
    drafts.push(row);
    existing.push({ slug: s.post_slug, q: nq, row: row as Row });
  }
}
drafts.sort((a, b) => (a.statement_date < b.statement_date ? -1 : a.statement_date > b.statement_date ? 1 : (a.source.post_slug ?? "") < (b.source.post_slug ?? "") ? -1 : (a.source.post_slug ?? "") > (b.source.post_slug ?? "") ? 1 : 0));
let next = census.reduce((m, r) => Math.max(m, Number(r.id.slice(slug.length + 1))), 0) + 1;
for (const d of drafts) census.push({ id: `${slug}-${String(next++).padStart(4, "0")}`, ...d });
writeJson(censusPath, census);
const toCode = drafts.filter((d) => !d.prefilter).length;
const summary = { forecaster: slug, channel: channel || "substack", prefix, files: files.length, posts_read: postsRead.size, added: drafts.length, to_code: toCode, prefiltered: drafts.length - toCode, duplicates: dupes, unverified_dropped: unverified, post_text_missing: noPost, total: census.length };
appendAudit({ script: "census-append", ...summary });
console.log(JSON.stringify(summary));
