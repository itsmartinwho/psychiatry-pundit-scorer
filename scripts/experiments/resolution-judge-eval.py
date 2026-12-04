"""Resolution-judge experiment: given only the evidence list a resolver recorded (titles, publishers, dates),
does a decision model reach the same state? Run over every outcome. It is a consistency check on the record,
not an independent resolution: the judge does no retrieval, and some evidence titles carry the resolver's reading.

usage: python3 scripts/experiments/resolution-judge-eval.py <cache-dir>
"""
import json, os, sys, time, urllib.request, concurrent.futures as cf
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))); os.chdir(ROOT)
CACHE = os.path.join(sys.argv[1], "resolution-judge-jev.jsonl"); os.makedirs(sys.argv[1], exist_ok=True)
KEY = os.environ.get("TYPESAFE_API_KEY") or dict(l.strip().split("=", 1) for l in open(os.environ.get("TYPESAFE_ENV", os.path.expanduser("~/Documents/Development/jev-ultrafast/.env"))) if "=" in l and not l.startswith("#"))["TYPESAFE_API_KEY"]

def jev(state, questions):
    body = json.dumps({"state": state, "model": "jev-latest", "questions": questions}).encode()
    for t in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request("https://api.typesafe.ai/v1/systemone", data=body, headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"}), timeout=120) as r:
                return json.load(r)
        except Exception:
            if t == 3: raise
            time.sleep(2 * (t + 1))

ev = {x["id"]: x for x in json.load(open("data/registry/events.json"))}
out = json.load(open("data/registry/outcomes.json"))
rechecked = {r["event_id"]: r for r in json.load(open("data/registry/rechecks.json"))} if os.path.exists("data/registry/rechecks.json") else {}
CRIT = {"occurred": "The evidence shows the proposition became true as the criterion defines it.",
        "not_occurred": "The evidence shows the proposition had not become true as of checked_through (pending reviews, complete response letters, advisory votes, filings and designations do not count).",
        "unresolvable": "The named source has stopped publishing or the criterion cannot be applied to the evidence."}
def work(o):
    e = ev[o["event_id"]]
    state = {"event": {"title": e["title"], "proposition": e["proposition"], "criterion": e["criterion"], "resolution_source": e["resolution_source"]["name"]},
             "checked_through": o["checked_through"], "evidence_found": [{k: v for k, v in x.items() if k in ("title", "publisher", "date")} for x in o["evidence"]]}
    a = jev(state, {"state": {"type": "choice", "instructions": "Using only `evidence_found`, judge whether `event.proposition` had become true as defined by `event.criterion` as of `checked_through`.", "criteria": CRIT}})["answers"]["state"]
    return {"event_id": o["event_id"], "choice": a["choice"], "p": a["probabilities"][a["choice"]], "conf": a["confidence"]}
done = {json.loads(l)["event_id"]: json.loads(l) for l in open(CACHE)} if os.path.exists(CACHE) else {}
todo = [o for o in out if o["event_id"] not in done]
with cf.ThreadPoolExecutor(8) as ex, open(CACHE, "a") as f:
    for r in ex.map(work, todo):
        done[r["event_id"]] = r; f.write(json.dumps(r) + "\n")
agree = [o for o in out if done[o["event_id"]]["choice"] == o["state"]]
print(f"judge agrees with the recorded state on {len(agree)}/{len(out)} outcomes")
for st in ("occurred", "not_occurred", "unresolvable"):
    sub = [o for o in out if o["state"] == st]; print(f"  recorded {st}: {sum(1 for o in sub if done[o['event_id']]['choice'] == st)}/{len(sub)}")
print("disagreements (candidates for the adversarial recheck):")
for o in out:
    d = done[o["event_id"]]
    if d["choice"] != o["state"]:
        print(f"  {o['event_id']} recorded={o['state']} judge={d['choice']} p={d['p']:.2f} rechecked={'yes' if o['event_id'] in rechecked else 'no'} | {ev[o['event_id']]['title'][:90]}")
low = sorted((done[o["event_id"]]["conf"], o["event_id"]) for o in agree)[:8]
print("lowest-confidence agreements:", [(round(c, 2), i) for c, i in low])
