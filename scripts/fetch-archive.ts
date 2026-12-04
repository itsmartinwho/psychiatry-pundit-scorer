// Rebuild an archive list (default data/raw/archive.json) from a Substack publication's archive endpoint.
// Since late 2026 the endpoint pages by cursor: it returns { posts, nextCursor } and rejects `offset` (HTTP 400)
// and page sizes above 25. The older shape (a bare array paged by offset) is still read if it comes back.
// Rows are unioned by post id with the existing file, so a row the endpoint drops on one run is kept.
//
//   tsx scripts/fetch-archive.ts                                   The Frontier Psychiatrists -> data/raw/archive.json
//   tsx scripts/fetch-archive.ts --forecaster angermayer             host and output from data/sources.json
//   tsx scripts/fetch-archive.ts --host <name or url> --out <file>   any other publication
//   tsx scripts/fetch-archive.ts --since 2026-09-01                stop paging once posts are older than this date
import fs from "node:fs";
import path from "node:path";
import { getJson } from "./lib/http";
import { corpus } from "./pipeline/common";

const arg = (name: string): string | undefined => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : undefined; };
const cp = corpus(arg("--forecaster"));
if (!arg("--host") && !cp.host) throw new Error(`data/sources.json lists no substack channel for ${cp.forecaster}`);
const hostArg = arg("--host") ?? (cp.host as string);
const HOST = hostArg.startsWith("http") ? hostArg.replace(/\/$/, "") : hostArg.includes(".") ? `https://${hostArg}` : `https://${hostArg}.substack.com`;
const OUT = path.resolve(__dirname, "..", arg("--out") ?? cp.archive);
const SINCE = arg("--since") ?? "";
const LIMIT = 25;

type Row = Record<string, unknown> & { id: number; slug: string; post_date: string; audience: string; type: string; title: string; canonical_url: string; wordcount: number | null };
type Page = Row[] | { posts: Row[]; nextCursor?: string | null };

async function crawl(): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string | null = null;
  for (let pageNo = 0; pageNo < 1000; pageNo++) {
    const url: string = `${HOST}/api/v1/archive?sort=new&limit=${LIMIT}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const page: Page = await getJson<Page>(url);
    const batch: Row[] = Array.isArray(page) ? page : page.posts ?? [];
    rows.push(...batch);
    cursor = Array.isArray(page) ? null : page.nextCursor ?? null;
    if (!batch.length || !cursor) break;
    if (SINCE && batch[batch.length - 1].post_date < SINCE) break;
  }
  return rows;
}

async function main() {
  const existing: Row[] = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, "utf8")) : [];
  const byId = new Map<number, Row>(existing.map((r) => [r.id, r]));
  const rows = await crawl();
  const fresh = rows.filter((r) => !byId.has(r.id)).length;
  console.error(`${HOST}: ${rows.length} rows fetched, ${fresh} not in ${path.relative(process.cwd(), OUT)}`);
  for (const r of rows) byId.set(r.id, r);
  const slim = [...byId.values()]
    .map((r) => ({
      id: r.id, slug: r.slug, title: r.title, subtitle: (r as { subtitle?: string }).subtitle ?? null,
      post_date: r.post_date, audience: r.audience, type: r.type, canonical_url: r.canonical_url,
      wordcount: r.wordcount ?? null, description: (r as { description?: string }).description ?? null,
      tags: (r as { tags?: string[] }).tags ?? ((r as { postTags?: { name: string }[] }).postTags ?? []).map((t) => t.name),
    }))
    .sort((a, b) => (a.post_date < b.post_date ? 1 : -1));
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(slim, null, 1));
  const aud: Record<string, number> = {};
  for (const r of slim) aud[r.audience] = (aud[r.audience] ?? 0) + 1;
  console.error(`${path.basename(OUT)}: ${slim.length} unique posts`, aud);
}
main().catch((e) => { console.error(e); process.exit(1); });
