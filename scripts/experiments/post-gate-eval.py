"""Post-level gate experiment: can a decision model tell the finder which posts (or chunks) are worth reading?

Gold = Muir's Substack posts with at least one admitted/void statement (47 of 1,123) vs the rest.
Two variants, one Jev call each: the whole post (truncated), and ~1,800-character chunks (post score = max chunk).
Needs the local post text (data/raw/posts, data/raw/paid; git-ignored).

usage: python3 scripts/experiments/post-gate-eval.py <cache-dir> [n_negative_posts=200] [workers=12]
"""
import json, os, random, re, sys, time, urllib.request, concurrent.futures as cf

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.chdir(ROOT)
CACHE_DIR = sys.argv[1]
N_NEG = int(sys.argv[2]) if len(sys.argv) > 2 else 200
WORKERS = int(sys.argv[3]) if len(sys.argv) > 3 else 12
os.makedirs(CACHE_DIR, exist_ok=True)
CACHE = os.path.join(CACHE_DIR, "post-gate-jev.jsonl")
CHUNK = 1800
WHOLE_MAX = 24000

KEY = os.environ.get("TYPESAFE_API_KEY")
if not KEY:
    env_path = os.environ.get("TYPESAFE_ENV", os.path.expanduser("~/Documents/Development/jev-ultrafast/.env"))
    KEY = dict(l.strip().split("=", 1) for l in open(env_path) if "=" in l and not l.startswith("#"))["TYPESAFE_API_KEY"]


def jev(state, questions, tries=4):
    body = json.dumps({"state": state, "model": "jev-latest", "questions": questions}).encode()
    for t in range(tries):
        try:
            req = urllib.request.Request("https://api.typesafe.ai/v1/systemone", data=body,
                                         headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.load(r)
        except Exception:  # noqa: BLE001
            if t == tries - 1:
                raise
            time.sleep(2 * (t + 1))


areas = json.load(open("data/areas.json"))
Q = {"has_forecast": {"type": "noul", "instructions":
     "Does `text` contain at least one sentence where the author, in their own sincere voice, states an expectation "
     "that a specific, observable thing will or will not happen in the future, decided by a third party (a regulator, "
     "trial, court, payer, company or market), within `area_definitions`? Answer yes even if only one such sentence "
     "is present or it is hedged (may, likely, I doubt). Answer no for pure explanation, history, advice, satire, "
     "personal news, or plans of the author's own organizations."}}


def load_post(slug):
    for d in ("data/raw/posts", "data/raw/paid"):
        p = f"{d}/{slug}.json"
        if os.path.exists(p):
            return json.load(open(p))
    return None


def chunks(text):
    paras = [p.strip() for p in re.split(r"\n\s*\n|\n", text) if p.strip()]
    out, cur = [], ""
    for p in paras:
        if cur and len(cur) + len(p) > CHUNK:
            out.append(cur); cur = p
        else:
            cur = (cur + "\n" + p) if cur else p
    if cur:
        out.append(cur)
    return out


statements = json.load(open("data/statements/owen.json"))
gold = {}
for s in statements:
    slug = s["source"].get("post_slug")
    if slug and s["status"] in ("admitted", "void"):
        gold.setdefault(slug, []).append(s["quote"])
all_slugs = [x[:-5] for d in ("data/raw/posts", "data/raw/paid") if os.path.isdir(d) for x in os.listdir(d) if x.endswith(".json")]
if not all_slugs:
    sys.exit("no local post text; run pnpm data:posts first")
rng = random.Random(20261204)
neg = sorted(set(all_slugs) - set(gold)); rng.shuffle(neg)
sample = sorted(gold) + neg[:N_NEG]

jobs = []  # (key, slug, kind, text)
words_total = 0
for slug in sample:
    p = load_post(slug)
    if not p or not p.get("text"):
        continue
    words_total += len(p["text"].split())
    head = {"title": p.get("title"), "post_date": (p.get("post_date") or "")[:10]}
    jobs.append((f"{slug}#whole", slug, "whole", {**head, "text": p["text"][:WHOLE_MAX]}))
    for n, c in enumerate(chunks(p["text"])):
        jobs.append((f"{slug}#c{n}", slug, "chunk", {**head, "text": c}))

done = {}
if os.path.exists(CACHE):
    for line in open(CACHE):
        r = json.loads(line); done[r["key"]] = r
todo = [j for j in jobs if j[0] not in done]
print(f"posts {len(sample)} ({len(gold)} gold-positive), {words_total} words; jobs {len(jobs)}; calling {len(todo)}", flush=True)


def work(j):
    key, slug, kind, state = j
    t0 = time.time()
    a = jev({**state, "area_definitions": areas}, Q)["answers"]
    return {"key": key, "slug": slug, "kind": kind, "score": a["has_forecast"]["noul"], "chars": len(state["text"]), "ms": int((time.time() - t0) * 1000)}


if todo:
    with cf.ThreadPoolExecutor(WORKERS) as ex, open(CACHE, "a") as out:
        futs = {ex.submit(work, j): j for j in todo}
        for n, fu in enumerate(cf.as_completed(futs), 1):
            try:
                r = fu.result()
            except Exception as e:  # noqa: BLE001
                print("ERR", futs[fu][0], str(e)[:120], flush=True); continue
            done[r["key"]] = r
            out.write(json.dumps(r) + "\n"); out.flush()
            if n % 200 == 0:
                print(f"  {n}/{len(todo)}", flush=True)

rows = [done[j[0]] for j in jobs if j[0] in done]
whole = {r["slug"]: r["score"] for r in rows if r["kind"] == "whole"}
cmax, csum_chars, ckept = {}, {}, {}
for r in rows:
    if r["kind"] == "chunk":
        cmax[r["slug"]] = max(cmax.get(r["slug"], 0), r["score"])
lat = sorted(r["ms"] for r in rows)
print(f"latency ms median {lat[len(lat)//2]} p90 {lat[int(len(lat)*.9)]}")
n_neg_pop = len(set(all_slugs) - set(gold))


def sweep(name, score):
    pos = [s for s in sample if s in gold and s in score]
    ng = [s for s in sample if s not in gold and s in score]
    print(f"\n== {name}: finder reads a post when score >= t  ({len(pos)} positive posts, {len(ng)} negative) ==")
    print("  t      recall(posts w/ admitted)  negatives skipped  finder reads (share of archive)")
    for t in [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]:
        tp = sum(1 for s in pos if score[s] >= t)
        sk = sum(1 for s in ng if score[s] < t)
        read = (tp / len(pos) * len(gold) + (1 - sk / len(ng)) * n_neg_pop) / (len(gold) + n_neg_pop)
        print(f"  {t:<5}  {tp/len(pos):>7.3f} ({len(pos)-tp} missed)        {sk/len(ng):>7.3f}            {read:>6.1%}")


sweep("whole post", whole)
sweep("max over chunks", cmax)

# chunk-level: does the chunk holding the admitted quote score high, and how much text survives?
chunk_rows = [r for r in rows if r["kind"] == "chunk"]
txt = {j[0]: j[3]["text"] for j in jobs if j[2] == "chunk"}
def norm(x): return re.sub(r"\s+", " ", x).strip().lower()
print("\n== chunk level: send only chunks with score >= t to the finder ==")
print("  t      admitted quotes whose chunk survives   text kept")
quote_chunks = []
for slug, quotes in gold.items():
    for q in quotes:
        part = norm(q.split(" ... ")[0])[:60]
        hit = [r for r in chunk_rows if r["slug"] == slug and part in norm(txt[r["key"]])]
        if hit:
            quote_chunks.append(max(h["score"] for h in hit))
tot_chars = sum(r["chars"] for r in chunk_rows)
for t in [0.05, 0.1, 0.2, 0.3, 0.4, 0.5]:
    kept = sum(r["chars"] for r in chunk_rows if r["score"] >= t)
    ok = sum(1 for s in quote_chunks if s >= t)
    print(f"  {t:<5}  {ok}/{len(quote_chunks)} = {ok/len(quote_chunks):.3f}                       {kept/tot_chars:>6.1%}")
