// Collect a forecaster's own X posts into data/raw/social/<forecaster>/x.json through the free FxTwitter profile
// endpoint. Best effort: the endpoint is an unofficial proxy, roughly four calls in ten fail and are retried, and
// how far back it pages varies by account and by day (4 December 2026: C_Angermayer 385 own posts back to August
// 2025, ScottMuirMD 421 back to June 2024, RickDoblin 599 back to 2010; an earlier run that day stopped ScottMuirMD
// after two pages). For a complete timeline use a paid scraper or the X API and write the same file shape
// (docs/ROUNDS.md). Posts are unioned by id with the file already there, so repeated runs only add, and the file is
// saved every ten pages, so a run that dies keeps what it read.
//   tsx scripts/fetch-x.ts --forecaster <slug> [--pages 60]
import fs from "node:fs";
import { rel, readJson, writeJson, argAfter, appendAudit, socialDocs, socialPath, type SocialDoc } from "./pipeline/common";

const forecaster = argAfter("--forecaster");
const pages = Number(argAfter("--pages", "60"));
const channels = readJson<{ forecasters: Record<string, { channels: { channel: string; handle?: string }[] }> }>(rel("data/sources.json")).forecasters[forecaster]?.channels ?? [];
const handle = channels.find((c) => c.channel === "x")?.handle;
if (!handle) { console.error(`data/sources.json lists no x handle for "${forecaster}"`); process.exit(2); }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Status = { id: string; url: string; text?: string; created_timestamp?: number; author?: { screen_name?: string }; replying_to?: unknown };
type Page = { code?: number; results?: Status[]; cursor?: { bottom?: string } };
let calls = 0, failed = 0;
async function get(url: string): Promise<Page | null> {
  for (let attempt = 0; attempt < 6; attempt++) {
    calls++;
    try {
      const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0", Accept: "application/json" }, signal: AbortSignal.timeout(30000) });
      const page = (await res.json()) as Page;
      if (page.code === 200 && page.results?.length) return page;
    } catch { /* retried below */ }
    failed++;
    await sleep(2000 + 2000 * attempt);
  }
  return null;
}
const byId = new Map<string, SocialDoc>(socialDocs(forecaster, "x").map((d) => [d.id, d]));
function save(): SocialDoc[] {
  const docs = [...byId.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : 1));
  fs.mkdirSync(rel(`data/raw/social/${forecaster}`), { recursive: true });
  writeJson(rel(socialPath(forecaster, "x")), docs);
  return docs;
}
async function main() {
  const before = byId.size;
  let cursor: string | undefined, read = 0, n = 0;
  for (; n < pages; n++) {
    const page = await get(`https://api.fxtwitter.com/2/profile/${handle}/statuses${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`);
    if (!page) break;
    for (const t of page.results ?? []) {
      read++;
      if ((t.author?.screen_name ?? "").toLowerCase() !== handle!.toLowerCase() || !t.text?.trim() || !t.created_timestamp) continue; // reposts of others are not the forecaster's words
      byId.set(t.id, { id: t.id, url: t.url, date: new Date(t.created_timestamp * 1000).toISOString().slice(0, 10), title: "", text: t.text, reply: Boolean(t.replying_to) });
    }
    cursor = page.cursor?.bottom;
    if (!cursor) break;
    if (n % 10 === 9) save();
    await sleep(1000);
  }
  const docs = save();
  appendAudit({ script: "fetch-x", forecaster, handle, pages: n, calls, failed_calls: failed, statuses_read: read, own_posts: docs.length, added: docs.length - before, from: docs[0]?.date ?? null, to: docs[docs.length - 1]?.date ?? null });
  console.log(`@${handle}: ${n} pages, ${calls} calls (${failed} failed), ${read} statuses read; ${docs.length} own posts stored (${docs.length - before} new), ${docs[0]?.date ?? "-"} to ${docs[docs.length - 1]?.date ?? "-"}`);
}
main().catch((e) => { console.error(e); process.exit(1); });
