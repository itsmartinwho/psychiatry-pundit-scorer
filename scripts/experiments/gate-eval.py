"""Admission-gate experiment: can a rubric decision model (Jev) cheaply pre-screen census statements?

Gold = the committed double-coded admission labels in data/statements/*.json.
Sample = every admitted and void statement + a seeded random sample of not-admitted ones.
Each statement gets ONE Jev call with two questions (a yes/no gate and the reason-code choice).
Results are cached in the scratch dir given as argv[1], so reruns cost nothing.

usage: python3 scripts/experiments/gate-eval.py <cache-dir> [n_rejects=600] [workers=12]
"""
import json, os, random, sys, time, urllib.request, concurrent.futures as cf

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.chdir(ROOT)
CACHE_DIR = sys.argv[1]
N_REJ = int(sys.argv[2]) if len(sys.argv) > 2 else 600
WORKERS = int(sys.argv[3]) if len(sys.argv) > 3 else 12
os.makedirs(CACHE_DIR, exist_ok=True)
CACHE = os.path.join(CACHE_DIR, "gate-jev.jsonl")

KEY = os.environ.get("TYPESAFE_API_KEY")
if not KEY:
    env_path = os.environ.get("TYPESAFE_ENV", os.path.expanduser("~/Documents/Development/jev-ultrafast/.env"))
    env = dict(l.strip().split("=", 1) for l in open(env_path) if "=" in l and not l.startswith("#"))
    KEY = env["TYPESAFE_API_KEY"]


def jev(state, questions, tries=4):
    body = json.dumps({"state": state, "model": "jev-latest", "questions": questions}).encode()
    for t in range(tries):
        try:
            req = urllib.request.Request("https://api.typesafe.ai/v1/systemone", data=body,
                                         headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.load(r)
        except Exception as e:  # noqa: BLE001
            if t == tries - 1:
                raise
            time.sleep(2 * (t + 1))


rules = json.load(open("data/rules/reason-codes.json"))
areas = json.load(open("data/areas.json"))
fc = {f["slug"]: f for f in json.load(open("data/forecasters.json"))}
st = {}
for f in ["owen", "angermayer", "doblin"]:
    for s in json.load(open(f"data/statements/{f}.json")):
        st[s["id"]] = s

ADMIT_TEXT = ("A checkable forecast: the forecaster asserts in their own sincere voice that a specific observable thing "
              "will or will not happen, a third party (not the forecaster's own organization) decides the outcome, it is "
              "inside the five areas, and it was not already publicly decided on the statement date.")
criteria = {"ADMIT": ADMIT_TEXT}
for r in rules["not_admitted"]:
    if r["code"] in ("DUPLICATE", "PARAPHRASE"):
        continue
    criteria[r["code"]] = r["label"] + ": " + r["test"]

QUESTIONS = {
    "gate": {"type": "noul", "instructions":
             "Read `quote` (use `context` only to fix referents). Could a careful coder plausibly ADMIT this as a scorable "
             "forecast under `admission_rule`? Answer yes when it is at least borderline: the forecaster's own sincere "
             "expectation about a specific, observable, third-party-decided future outcome in one of `area_definitions`. "
             "Answer no only when it clearly fails: a slogan or vague trend, the forecaster's own organization's plans "
             "(see `affiliations`), advice (should/must), someone else's view, satire, already decided, outside the areas, "
             "or not a forecast at all."},
    "reason": {"type": "choice", "instructions":
               "Apply the intake rule to `quote` (read `context` only to fix referents). Pick ADMIT if the statement is a "
               "scorable forecast, else the one reason code whose test it fails first.", "criteria": criteria},
}


def state_for(s):
    f = fc.get(s["forecaster"], {})
    return {
        "forecaster": f.get("name", s["forecaster"]),
        "affiliations": [{"entity": a["entity"], "role": a.get("role"), "aliases": a.get("aliases", [])} for a in f.get("affiliations", [])],
        "statement_date": s["statement_date"],
        "quote": s["quote"],
        "context": s.get("context"),
        "source_title": s["source"].get("title"),
        "area_definitions": areas,
        "admission_rule": ADMIT_TEXT,
    }


# ---- sample ----
rng = random.Random(20261204)
pos = [i for i, s in st.items() if s["status"] in ("admitted", "void")]
neg = [i for i, s in st.items() if s["status"] == "not_admitted" and s.get("reason_code") not in ("DUPLICATE", "PARAPHRASE")]
rng.shuffle(neg)
sample = pos + neg[:N_REJ]

done = {}
if os.path.exists(CACHE):
    for line in open(CACHE):
        r = json.loads(line)
        done[r["id"]] = r
todo = [i for i in sample if i not in done]
print(f"sample {len(sample)} (pos {len(pos)}, neg {min(N_REJ, len(neg))}); cached {len(sample) - len(todo)}; calling {len(todo)}", flush=True)


def work(sid):
    t0 = time.time()
    a = jev(state_for(st[sid]), QUESTIONS)["answers"]
    return {"id": sid, "gate": a["gate"]["noul"], "p_admit": a["reason"]["probabilities"].get("ADMIT", 0.0),
            "choice": a["reason"]["choice"], "conf": a["reason"]["confidence"], "ms": int((time.time() - t0) * 1000)}


if todo:
    with cf.ThreadPoolExecutor(WORKERS) as ex, open(CACHE, "a") as out:
        futs = {ex.submit(work, i): i for i in todo}
        for n, fu in enumerate(cf.as_completed(futs), 1):
            try:
                r = fu.result()
            except Exception as e:  # noqa: BLE001
                print("ERR", futs[fu], e, flush=True)
                continue
            done[r["id"]] = r
            out.write(json.dumps(r) + "\n"); out.flush()
            if n % 50 == 0:
                print(f"  {n}/{len(todo)}", flush=True)

# ---- evaluate ----
rows = [done[i] for i in sample if i in done]
P = [r for r in rows if st[r["id"]]["status"] in ("admitted", "void")]
N = [r for r in rows if st[r["id"]]["status"] == "not_admitted"]
scale = len(neg) / max(1, len(N))  # weight sampled rejects back up to the full reject population
print(f"\nscored {len(rows)}: {len(P)} gold-admitted (incl. void), {len(N)} gold-rejected (x{scale:.2f} to population)")
lat = sorted(r["ms"] for r in rows)
print(f"latency ms: median {lat[len(lat)//2]}, p90 {lat[int(len(lat)*.9)]}")


def sweep(name, score):
    print(f"\n== {name}: pass to the expensive coders when score >= t ==")
    print("  t      recall(admitted)  rejects filtered  missed  expensive-coding load vs today")
    for t in [0.02, 0.05, 0.1, 0.15, 0.2, 0.3, 0.4, 0.5]:
        tp = sum(1 for r in P if score(r) >= t)
        fn = len(P) - tp
        filtered = sum(1 for r in N if score(r) < t)
        load = (tp + (len(N) - filtered) * scale) / (len(P) + len(N) * scale)
        print(f"  {t:<5}  {tp/len(P):>7.3f}           {filtered/len(N):>7.3f}        {fn:>4}    {load:>6.1%}")


sweep("gate (yes/no)", lambda r: r["gate"])
sweep("P(ADMIT) from reason-code choice", lambda r: r["p_admit"])
sweep("max(gate, P(ADMIT))", lambda r: max(r["gate"], r["p_admit"]))

# exact reason-code agreement on rejects, and which codes leak through / get wrongly filtered
agree = sum(1 for r in N if r["choice"] == st[r["id"]].get("reason_code"))
print(f"\nreason-code exact agreement on gold rejects: {agree}/{len(N)} = {agree/len(N):.2f}")
missed = sorted((max(r["gate"], r["p_admit"]), r["id"]) for r in P)[:12]
print("lowest-scoring gold-admitted statements (the ones a gate would lose first):")
for sc, i in missed:
    print(f"  {sc:.2f} {i} [{st[i]['status']}] {st[i]['quote'][:130]!r}")
