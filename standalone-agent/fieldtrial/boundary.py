"""Compare public-only validation to declared domains and separately authored labels."""
from __future__ import annotations

import argparse
from collections import Counter
from discovery.record import digest, load
from integrated_agent.runtime import Runtime
from .analysis import ANALYSIS, by_id
from .authority_check import stable
from .campaign import RECORDS
from .contract import HERE, BATCH, check
from .evaluation import publish, SHADOW
from .input_replay import inputs_of, SIG, inspect, REPORT
from .investigation.preflight import read, diagnostics
from .public_args import validate

CASES = HERE / "arg_cases/cases.json"
RESULT = BATCH / "boundary.json"


def verdict(t, x):
    used = []
    event = SIG[t].read(x, used.append, validate=lambda y: validate(t, y))
    accepted = event["kind"] == "read"
    check(
        used == ([x] if accepted else []) and accepted == ("readings" in event),
        "invalid observation",
    )
    return accepted, event.get("reason", None if accepted else "fields")


def summarize(items):
    out = {}
    for name in ("shape", "public", "domain"):
        out[name] = dict(
            legal=sum(r["valid"] for r in items),
            illegal=sum(not r["valid"] for r in items),
            rejected=sum(not r[name] for r in items),
            missed=sum(r[name] and not r["valid"] for r in items),
            false_alarm=sum(not r[name] and r["valid"] for r in items),
        )
    return out


def compute():
    archived = load(ANALYSIS)
    original = list(
        inputs_of(load(RECORDS)["records"], by_id(archived["rows"]), by_id(load(SHADOW)))
    )
    auth, extra = read("authority"), load(CASES)
    check(auth.keys() == extra.keys() == SIG.keys(), "case tasks")
    tables = {"sample": [], "controls": [], "new": []}
    seen = set()
    ids = set()
    rt = Runtime()
    for t, sig in SIG.items():
        spec = auth[t]
        generated = [
            (r["where"] + "." + str(r["i"]), r["x"], r["domain"])
            for r in original
            if r["task"] == t
        ]
        control = [
            (str(i), p, ok)
            for ok, points in ((True, spec["yes"] + diagnostics(t)), (False, spec["no"]))
            for i, p in enumerate(points)
        ]
        new = [(r["id"], r["x"], r["valid"]) for r in extra[t]]
        check(
            len(new) == len({k for k, _, _ in new}) and 8 <= len(new) <= 12,
            "duplicate case or count",
        )
        check(not ids.intersection(k for k, _, _ in new), "not unique ids")
        ids.update(k for k, _, _ in new)
        for cohort, samples in (("sample", generated), ("controls", control), ("new", new)):
            actual = stable(rt, {}, spec["valid"], [x for _, x, _ in samples])
            for (key, x, ok), domain in zip(samples, actual, strict=True):
                check(type(ok) is bool and type(domain) is bool, "missing verdict")
                if cohort != "new":
                    check(ok == domain, "recorded domain drift")
                before = digest(x)
                allowed, diagnostic = verdict(t, x)
                check(before == digest(x), "silently changed arguments")
                tables[cohort].append(
                    dict(
                        task=t,
                        id=key,
                        input=before,
                        valid=ok,
                        shape=inspect(sig, x),
                        public=allowed,
                        domain=domain,
                        reason=diagnostic,
                        previously_seen=(t, before) in seen,
                    )
                )
                seen.add((t, before))
    return dict(
        cases=digest(extra),
        inputs=digest(load(REPORT)),
        reports={name: summarize(items) for name, items in tables.items()},
        new_overlap=sum(x["previously_seen"] for x in tables["new"]),
        disagreements=[
            r
            for group in tables.values()
            for r in group
            if r["valid"] != r["public"] or r["valid"] != r["domain"]
        ],
        reasons={
            k: dict(Counter(r["reason"] for r in batch if r["reason"]))
            for k, batch in tables.items()
        },
        measurements=digest(tables),
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--create", action="store_true")
    args = parser.parse_args()
    out = compute()
    publish(RESULT, out, args.create)
    print(out["reports"])
    print(
        "new overlap",
        out["new_overlap"],
        "disagreements",
        [(r["task"], r["id"]) for r in out["disagreements"]],
    )
