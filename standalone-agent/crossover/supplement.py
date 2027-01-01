"""Separate secondary checks. No connections or edits to the primary endpoint."""
import argparse
from collections import Counter
from pathlib import Path

from discovery.record import digest, load, save
from .__main__ import BATCH, combine, locked, reconstruct
from .judge import bank, check, grade, preflight, validate
from .ledger import ROOT
from .protocol import EXTRA, MODELS

EXTRA_CHECKS = ROOT/"holdout/extra.json"


def extended():
    public, private = bank()
    extra = load(EXTRA_CHECKS)
    check(set(extra) == {"s1","s2","m1","m2","h1","h2"}, "six tasks required")
    p = {k:public[k] for k in extra}
    q = {k:dict(private[k], tests=private[k]["tests"] + more) for k,more in extra.items()}
    validate(p, q)
    for k, more in extra.items():
        check(len(more) == 36, "expected 36 new checks")
        q[k]["tests"] = more
    return p, q


def stress(anon, scores):
    p, q = extended()
    preflight(p, q)
    selected = [a for a in anon if a["task"] in p]
    by_id = {s["id"]:s for s in scores}
    rows = []
    for g in grade(selected, p, q):
        s = by_id[g["id"]]
        check(g["version"] == s["version"] and g["public_failed"] == s["public_failed"],
              "version drift or public verdict changed")
        rows.append(dict(id=g["id"], task=s["task"], version=g["version"], binding=g["binding"],
                         initial=s["ok"], extra_failed=g["hidden_failed"],
                         combined=s["ok"] and g["ok"], error=g["error"]))
    return dict(bank=digest(load(EXTRA_CHECKS)), rows=rows)


def choose(first, second):
    """No hidden fields, only completed files failing at least one example permit a redraw."""
    if first["version"] and first["public_failed"]:
        return [first, second]
    return [first]


def aggregate(paths):
    def total(key):
        xs = [a[key] for path in paths for a in path]
        return None if None in xs else sum(xs)
    return dict(n=len(paths), ok=sum(path[-1]["ok"] for path in paths),
                wrong=sum(path[-1]["submitted"] and not path[-1]["correct"] for path in paths),
                calls=total("calls"), tokens=total("tokens"), ms=total("ms"))


def alternatives(scores):
    by_key = {(s["model"],s["arm"],s["task"],s["rep"]):s for s in scores}
    rows = []
    for model in MODELS:
        for direct, planned in ("AB", "CD"):
            for rep in (1,2):
                pairs = [(s, by_key[model,direct,s["task"],3-rep],
                         by_key[model,planned,s["task"],rep]) for s in scores
                         if s["model"] == model and s["arm"] == direct and s["rep"] == rep]
                retry = [choose(a,b) for a,b,c in pairs]
                rows.append(dict(model=model, direct=direct, planned=planned, first=rep,
                    once=aggregate([[a] for a,b,c in pairs]), retry=aggregate(retry),
                    second_used=[r[0]["task"] for r in retry if len(r)>1],
                    plan=aggregate([[c] for a,b,c in pairs])))
    return rows


def diagnostic(scores):
    results = []
    for m in MODELS:
        model = [r for r in scores if r["model"] == m]
        for arm in "KABCDEVO":
            trials = [r for r in model if r["arm"] == arm]
            stages = Counter()
            for r in trials:
                if r["version"]:
                    key = "public" if r["public_failed"] else "hidden" if r["hidden_failed"] else "ok"
                elif r["deferred"]:
                    key = "deferred"
                else:
                    key = ("prepare" if arm in EXTRA and r["calls"] == 1 else "deliver") + "-" + r["error"]
                stages[key] += 1
            results.append(dict(model=m, arm=arm, outcomes=dict(stages),
                                versions=sum(bool(r["version"]) for r in trials),
                                **aggregate([[r] for r in trials])))
    return results


def paired_files(scores):
    rows = []
    by_key = {(s["model"],s["arm"],s["task"],s["rep"]):s for s in scores}
    for m in MODELS:
        for a,b in ("BA","DC","CA","DB","BE","VA","OV"):
            pairs = []
            for (model,arm,k,rep),left in by_key.items():
                if m == model and arm == a and (m,b,k,rep) in by_key:
                    pairs.append((left,by_key[m,b,k,rep]))
            returns = [(l,r) for l,r in pairs if l["version"] and r["version"]]
            rows.append(dict(model=m, contrast=a+"-"+b, total=len(pairs), both=len(returns),
                             left=sum(l["ok"] for l,r in returns), right=sum(r["ok"] for l,r in returns)))
    return rows


def secondary(anon, scores):
    return dict(scores=digest(scores), stages=diagnostic(scores), pairs=paired_files(scores),
                alternatives=alternatives(scores), stress=stress(anon,scores))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--save", action="store_true")
    args = p.parse_args()
    seal = locked()
    anon, results = reconstruct(seal, load(BATCH/"records.json"))
    scores = combine(seal, results, load(BATCH/"grades.json"))
    check(scores == load(BATCH/"scored.json"), "source drift")
    result = secondary(anon, scores)
    path = BATCH/"secondary.json"
    if args.save:
        save(path, result)
    else:
        check(load(path) == result, "secondary drift")
    print("verified", digest(result))


if __name__ == "__main__":
    main()
