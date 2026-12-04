// Freeze the intake files: hash and timestamp before any outcome is looked up (rule 12).
import fs from "node:fs";
import { rel, readJson, writeJson, sha256, appendAudit, forecasterSlugs } from "./common";
//   tsx scripts/pipeline/freeze.ts <release> [--note "..."]   hash the intake files as they are now
//   tsx scripts/pipeline/freeze.ts check [<release>]           compare a release (default: the last) with the files now.
//       The merge after resolution settles the prospective tag (it needs the outcome date), so an intake file may
//       differ from its pre-resolution freeze in that tag alone. Each frozen intake file therefore carries a second
//       hash, taken with the prospective and retrospective tags removed, and the ids that were prospective at the
//       freeze. The check passes a file whose second hash still matches, names the items whose tag moved, and
//       fails on any other change.
type Tagged = { id: string; tags?: string[] };
const untagged = (raw: string): { sha: string; prospective: string[] } | null => {
  let data: unknown; try { data = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(data) || !data.every((x) => x && typeof x === "object" && Array.isArray((x as Tagged).tags))) return null;
  const items = data as Tagged[];
  const prospective = items.filter((it) => it.tags!.includes("prospective")).map((it) => it.id);
  return { sha: sha256(JSON.stringify(items.map((it) => ({ ...it, tags: it.tags!.filter((t) => t !== "prospective" && t !== "retrospective") })))), prospective };
};
if (process.argv[2] === "check") {
  const releases = readJson<{ releases: { release: string; files: { path: string; sha256: string; sha256_untagged?: string; prospective_ids?: string[] }[] }[] }>(rel("data/intake/freeze.json")).releases;
  const r = process.argv[3] ? releases.find((x) => x.release === process.argv[3]) : releases[releases.length - 1];
  if (!r) { console.error(`no freeze release ${process.argv[3]}`); process.exit(2); }
  let bad = 0;
  for (const f of r.files) {
    const raw = fs.readFileSync(rel(f.path), "utf8");
    if (sha256(raw) === f.sha256) continue;
    const now = untagged(raw);
    if (now && f.sha256_untagged && now.sha === f.sha256_untagged) {
      const was = new Set(f.prospective_ids ?? []), is = new Set(now.prospective);
      const moved = [...[...was].filter((id) => !is.has(id)).map((id) => `${id} (now retrospective)`), ...[...is].filter((id) => !was.has(id)).map((id) => `${id} (now prospective)`)];
      console.log(`${f.path}: differs from release ${r.release} only in the prospective tag of ${moved.join(", ")}`);
    } else { bad++; console.log(`${f.path}: CHANGED since release ${r.release}`); }
  }
  console.log(bad ? `${bad} file(s) changed since release ${r.release}` : `release ${r.release}: ${r.files.length} files match, apart from any prospective tags listed`);
  process.exit(bad ? 1 : 0);
}
const release = process.argv[2] ?? "1.0.0";
const slugs = forecasterSlugs();
const files = [...slugs.map((s) => `data/intake/${s}.json`), ...slugs.map((s) => `data/intake/coder-b/${s}.json`), "data/registry/events.json", ...slugs.map((s) => `data/statements/${s}.json`)].filter((f) => fs.existsSync(rel(f)));
const entry = { release, frozen_at: new Date().toISOString(), files: files.map((f) => { const raw = fs.readFileSync(rel(f), "utf8"); const u = /^data\/intake\/[a-z]+\.json$/.test(f) ? untagged(raw) : null; return { path: f, sha256: sha256(raw), ...(u ? { sha256_untagged: u.sha, prospective_ids: u.prospective } : {}) }; }), note: process.argv.includes("--note") ? process.argv[process.argv.indexOf("--note") + 1] : "Intake frozen before resolution; an item is retrospective (coded after its outcome was public) unless tagged prospective." };
const existing = fs.existsSync(rel("data/intake/freeze.json")) ? readJson<{ releases: unknown[] }>(rel("data/intake/freeze.json")) : { releases: [] };
existing.releases.push(entry);
writeJson(rel("data/intake/freeze.json"), existing);
appendAudit({ script: "freeze", release, files: entry.files.length });
console.log(`frozen ${entry.files.length} files for release ${release} at ${entry.frozen_at}`);
