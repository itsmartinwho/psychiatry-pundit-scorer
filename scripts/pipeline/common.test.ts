import { describe, expect, it } from "vitest";
import { corpus, forecasterSlugs, quoteVerifies, norm, readJson, rel, runDate, socialGatePath, socialPath, today } from "./common";
import { FORECASTER_SLUGS, ItemId } from "../../lib/data/schema";
import { rawPostFiles } from "../../lib/data/paths";

describe("round helpers", () => {
  it("reads the round date out of a run id", () => {
    expect(runDate("intake-2026-09-14b")).toBe("2026-09-14");
    expect(runDate("extract-2026-12-04")).toBe("2026-12-04");
    expect(runDate("research")).toBeNull();
    expect(runDate(undefined)).toBeNull();
  });
  it("takes the round date from ROUND_DATE and refuses a malformed one", () => {
    const before = process.env.ROUND_DATE;
    process.env.ROUND_DATE = "2026-12-04";
    expect(today()).toBe("2026-12-04");
    process.env.ROUND_DATE = "4 December";
    expect(() => today()).toThrow();
    if (before === undefined) delete process.env.ROUND_DATE; else process.env.ROUND_DATE = before;
  });
  it("verifies a quote part by part against normalized text", () => {
    const text = norm("He said the FDA “will not” approve it — not this year, and then went on.");
    expect(quoteVerifies('the FDA "will not" approve it - not this year', text)).toBe(true);
    expect(quoteVerifies("the FDA ... and then went on", text)).toBe(true);
    expect(quoteVerifies("the FDA will approve it", text)).toBe(false);
  });
});

describe("forecaster registry", () => {
  it("lists the same forecasters in forecasters.json, the schema and sources.json", () => {
    const sources = readJson<{ primary: string; forecasters: Record<string, unknown> }>(rel("data/sources.json"));
    expect(forecasterSlugs().sort()).toEqual([...FORECASTER_SLUGS].sort());
    expect(Object.keys(sources.forecasters).sort()).toEqual([...FORECASTER_SLUGS].sort());
    expect(FORECASTER_SLUGS[0]).toBe(sources.primary);
    for (const slug of FORECASTER_SLUGS) expect(ItemId.safeParse(`${slug}-0001`).success).toBe(true);
    expect(ItemId.safeParse("nobody-0001").success).toBe(false);
  });
  it("keeps the release paths for the primary forecaster and gives every other one its own corpus", () => {
    const primary = corpus();
    expect(primary).toMatchObject({ primary: true, archive: "data/raw/archive.json", postDirs: ["data/raw/posts", "data/raw/paid"], gate: "data/raw/gate-posts.json", packetPrefix: "extract" });
    const other = corpus("angermayer");
    expect(other).toMatchObject({ primary: false, archive: "data/raw/archive-angermayer.json", postDirs: ["data/raw/comparators/angermayer/posts"], gate: "data/raw/gate-posts-angermayer.json", packetPrefix: "angermayer-extract" });
    expect(other.host).toMatch(/substack\.com$/);
    expect(() => corpus("nobody")).toThrow();
  });
  it("looks up a raw post in the forecaster's own corpus", () => {
    expect(rawPostFiles("a-post")).toEqual(["raw/posts/a-post.json", "raw/paid/a-post.json"]);
    expect(rawPostFiles("a-post", "angermayer")).toEqual(["raw/comparators/angermayer/posts/a-post.json"]);
    expect(rawPostFiles("a-post", FORECASTER_SLUGS[0])).toContain("raw/posts/a-post.json");
  });
  it("names the social stores by forecaster and channel", () => {
    expect(socialPath("owen", "x")).toBe("data/raw/social/owen/x.json");
    expect(socialGatePath("owen", "x")).toBe("data/raw/gate-x-owen.json");
  });
});
