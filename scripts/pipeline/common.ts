import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export const ROOT = path.resolve(__dirname, "../..");
export const rel = (...p: string[]) => path.join(ROOT, ...p);
export const readJson = <T = unknown>(p: string): T => JSON.parse(fs.readFileSync(p, "utf8")) as T;
export const writeJson = (p: string, v: unknown) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 1) + "\n"); };
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Normalization used for quote verification: curly quotes, dashes, ellipses and whitespace. */
export const norm = (s: string) =>
  s.replace(/[‘’‚‛]/g, "'").replace(/[“”„‟]/g, '"').replace(/…/g, "...").replace(/[–—]/g, "-").replace(/ /g, " ").replace(/\s+/g, " ").trim().toLowerCase();

/** Where one forecaster's Substack corpus lives. The primary forecaster keeps the release-1 paths; every other
 *  forecaster gets data/raw/archive-<slug>.json (tracked), data/raw/comparators/<slug>/posts (bodies, git-ignored)
 *  and data/raw/gate-posts-<slug>.json. Packets share data/raw/packets, told apart by their prefix. */
export interface Corpus { forecaster: string; name: string; primary: boolean; host: string | null; publication: string; archive: string; postDirs: string[]; gate: string; packetPrefix: string }
type SourcesFile = { primary: string; forecasters: Record<string, { channels: { channel: string; host?: string; label?: string }[] }> };
export function corpus(slug?: string): Corpus {
  const src = readJson<SourcesFile>(rel("data/sources.json"));
  const s = slug || src.primary;
  const f = src.forecasters[s];
  if (!f) throw new Error(`data/sources.json has no forecaster "${s}"`);
  const sub = f.channels.find((c) => c.channel === "substack");
  const primary = s === src.primary;
  const name = readJson<{ slug: string; name: string }[]>(rel("data/forecasters.json")).find((x) => x.slug === s)?.name ?? s;
  return { forecaster: s, name, primary, host: sub?.host ?? null, publication: sub?.label ?? "", archive: primary ? "data/raw/archive.json" : `data/raw/archive-${s}.json`, postDirs: primary ? ["data/raw/posts", "data/raw/paid"] : [`data/raw/comparators/${s}/posts`], gate: primary ? "data/raw/gate-posts.json" : `data/raw/gate-posts-${s}.json`, packetPrefix: primary ? "extract" : `${s}-extract` };
}

/** A social channel's collected posts: data/raw/social/<forecaster>/<channel>.json (git-ignored, other people's
 *  text), one record per post. Written by scripts/fetch-x.ts or by a collection agent (docs/ROUNDS.md). */
export interface SocialDoc { id: string; url: string; date: string; title?: string; text: string; reply?: boolean }
export const socialPath = (forecaster: string, channel: string): string => `data/raw/social/${forecaster}/${channel}.json`;
export const socialDocs = (forecaster: string, channel: string): SocialDoc[] => (fs.existsSync(rel(socialPath(forecaster, channel))) ? readJson<SocialDoc[]>(rel(socialPath(forecaster, channel))) : []);
export const socialGatePath = (forecaster: string, channel: string): string => `data/raw/gate-${channel}-${forecaster}.json`;

const textCache = new Map<string, { text: string; rec: RawPost } | null>();
export interface RawPost { slug: string; title: string; post_date: string; audience: string; type: string; canonical_url: string; text: string; text_words?: number; complete?: boolean }
export function rawPost(slug: string, dirs: string[] = ["data/raw/posts", "data/raw/paid"]): { text: string; rec: RawPost } | null {
  const key = `${dirs[0]}|${slug}`;
  if (textCache.has(key)) return textCache.get(key)!;
  for (const dir of dirs) {
    const f = rel(dir, `${slug}.json`);
    if (fs.existsSync(f)) { const rec = readJson<RawPost>(f); const v = { text: norm(rec.text ?? ""), rec }; textCache.set(key, v); return v; }
  }
  textCache.set(key, null);
  return null;
}

/** A quote verifies when every " ... " part is a substring of the normalized post text. */
export function quoteVerifies(quote: string, text: string): boolean {
  const parts = norm(quote).split(" ... ").map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((p) => p.length >= 6 && text.includes(p));
}

export function appendAudit(entry: Record<string, unknown>) {
  fs.mkdirSync(rel("data/audit"), { recursive: true });
  fs.appendFileSync(rel("data/audit/log.jsonl"), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
}

export const isoDate = (d: string): string => d.slice(0, 10);

/** Value after a command-line flag, or the default. */
export const argAfter = (flag: string, dflt = ""): string => { const i = process.argv.indexOf(flag); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : dflt; };
/** The date a round stamps on what it writes: --today YYYY-MM-DD, else ROUND_DATE, else the system date. */
export const today = (): string => { const t = argAfter("--today", process.env.ROUND_DATE ?? new Date().toISOString().slice(0, 10)); if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) throw new Error(`--today must be YYYY-MM-DD (${t})`); return t; };
/** Every forecaster in data/forecasters.json, in file order. Scripts loop over this, never over a fixed list. */
export const forecasterSlugs = (): string[] => readJson<{ slug: string }[]>(rel("data/forecasters.json")).map((f) => f.slug);
/** The date inside a run id such as "intake-2026-09-14b", or null. */
export const runDate = (run: unknown): string | null => { const m = /(\d{4}-\d{2}-\d{2})/.exec(String(run ?? "")); return m ? m[1] : null; };
