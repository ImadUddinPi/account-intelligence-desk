"""Check whether the best two contacts at the top lookalike companies of an account still work there.

    pipeline/.venv/Scripts/python.exe scripts/verify-lookalike-people.py food-forward-summit-canada [--companies 20] [--per 2] [--judge gpt-6-luna]

Reads data/dossiers/<slug>.lookalike-people.json and <slug>.lookalikes(.icp).json, takes the first N companies in the order the brief shows
(tier A, sponsor over exhibitor over speaker, Canadian event first, then score) and their best contacts. Each person is checked by the gtm-workflows
employment judge (it searches and opens pages itself and must cite one for CURRENT; UNCLEAR is a valid answer). Writes
data/dossiers/<slug>.lookalike-people.verified.json, shown on the brief. Calls the local gateway only; 0 Clay credits.
"""
import argparse, json, re, sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent.parent
GTM = Path(r"C:\Users\io\gtm-workflows")
sys.path.insert(0, str(GTM / "clay-campaign-builder"))
sys.path.insert(0, str(GTM / "pipeline"))
sys.path.insert(0, str(GTM / "pipeline" / "scripts"))
from pipeline import config, gateway, webtools  # noqa: E402
import audit_employment as ae  # noqa: E402

ap = argparse.ArgumentParser()
ap.add_argument("slug"); ap.add_argument("--companies", type=int, default=20); ap.add_argument("--per", type=int, default=2)
ap.add_argument("--judge", default=config.DEFAULT_MODEL)
a = ap.parse_args()
d = HERE / "data" / "dossiers"
people = json.loads((d / f"{a.slug}.lookalike-people.json").read_text(encoding="utf-8"))["companies"]
look = json.loads((d / f"{a.slug}.lookalikes.json").read_text(encoding="utf-8"))["rows"]
tiers = json.loads((d / f"{a.slug}.lookalikes.icp.json").read_text(encoding="utf-8"))["tiers"]
ev = {r["name"].lower(): r for r in look if r.get("q2") == "yes"}


def what(n):
    m = str((ev.get(n.lower()) or {}).get("q2_evidence") or "").split(" | ")
    return " | ".join(x for x in m[1:] if not x.startswith(("Source:", "Disqualifiers:")))


def strength(n):
    w = what(n)
    role = 3 if re.search(r"sponsor|presenting|co-host|partner", w, re.I) else 2 if re.search(r"exhibitor|booth", w, re.I) else 1
    ca = 1 if re.search(r"canada|canadian|ontario|toronto|quebec|québec|montr|alberta|calgary|edmonton|red deer|british columbia|vancouver|saskatchewan|regina|saskatoon|halifax|manitoba|winnipeg|mississauga|ottawa|markham", w, re.I) else 0
    return role + ca


order = sorted([t for t in tiers if t["tier"] == "A"], key=lambda t: (-strength(t["name"]), -t["score"]))


def norm(n):
    return re.sub(r"\b(inc|ltd|limited|corp|co|company|the)\b|[^a-z0-9]+", " ", n.lower()).strip()


def find(name):
    n = norm(name)
    for c, v in people.items():
        m = norm(c)
        if m and (m == n or m in n or n in m):
            return c, v
    return None, None


todo, seen = [], set()
for t in order:
    c, v = find(t["name"])
    if not v or c in seen:
        continue
    seen.add(c)
    for p in v["top"][:a.per]:
        todo.append({"company": c, **p})
    if len(seen) >= a.companies:
        break
print(f"checking {len(todo)} people at {len(seen)} companies with {a.judge}", flush=True)


def one(p):
    webtools.reset_budget()
    prompt = ae.PROMPT.format(today=date.today().isoformat(), name=p["name"], title=p["title"], company=p["company"], domain=p.get("domain"), linkedin=p.get("linkedin"))
    try:
        r = gateway.run_gateway(prompt, ae.SCHEMA, model=a.judge, effort="low", tools=("WebSearch", "WebFetch"))
        return {**p, "verdict": r.output["verdict"], "evidence": r.output["evidence"][:400], "url": r.output["source_url"], "date": r.output["source_date"]}
    except Exception as e:
        return {**p, "verdict": "error", "evidence": f"{type(e).__name__}: {str(e)[:150]}"}


with ThreadPoolExecutor(3) as ex:
    res = list(ex.map(one, todo))
out = {"run": date.today().isoformat(), "judge": a.judge, "note": "The judge searches the web and must cite a page opened today or dated; UNCLEAR means it could not settle it, not that the person left.", "people": res}
(d / f"{a.slug}.lookalike-people.verified.json").write_text(json.dumps(out, indent=1, ensure_ascii=False), encoding="utf-8")
from collections import Counter
print(Counter(r["verdict"] for r in res))
