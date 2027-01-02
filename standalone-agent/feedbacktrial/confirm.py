"""Join only after the anonymous score lock, and rederive each paid bound independently."""
from concurrent.futures import ThreadPoolExecutor
from collections import Counter
from discovery.record import digest, load, encode
from engineering.runner import run_tests
from .campaign import accounts, locked, RECORDS, GATE
from .design import check, HERE, BATCH, bank, settings
from .loop import masked
from .observations import measure
from .score import binding, SCORES, LOCK
from . import audit


def inputs():
    seal = locked()
    archive = load(RECORDS)
    groups, records = seal["groups"], archive["records"]
    check(
        archive["seal"] == digest(seal) and len(accounts(groups, records)) == archive["charged"],
        "wrong ledger",
    )
    gate = load(GATE)
    check(settings(groups[:18], records[:18]) == gate, "settings changed")
    endpoints = masked(groups, records)
    scores = load(SCORES)
    check(binding(endpoints, scores) == load(LOCK), "anonymous lock not matched")
    return seal, gate, archive, scores


def audit_account(bundle):
    from .recount import audit as recount

    result = recount(*bundle)
    check(result["binding"] == load(LOCK), "independent score binding")
    return result


def retest(bundle):
    """Observe every distinct final version once per group. Never pool inputs across groups."""
    seal, _, archive, _ = bundle
    cases = bank()

    def subject(pair):
        g, r = pair
        trace = {}
        case = cases[g["task"]]
        for v in r["rows"]:
            if v["op"] != "submit":
                continue
            key = digest(v["files"])
            if key in trace:
                continue
            result = measure(case, r["base"]["events"], v["files"], key)
            result.pop("us")
            if v["arm"] == "P":
                check(
                    result == {k: v for k, v in r["measure"].items() if k != "us"},
                    "draft inconsistency",
                )
            trace[key] = result
        return g["id"], trace

    with ThreadPoolExecutor(4) as pool:
        return dict(
            pool.map(subject, zip(seal["groups"][18:], archive["records"][18:], strict=True))
        )


def public_stops(bundle, cases):
    """Recover the exact rejected proposal even for keep after a failed edit."""
    seal, _, archive, _ = bundle
    for g, r in zip(seal["groups"][18:], archive["records"][18:], strict=True):
        if g["panel"] == "n":
            current = cases[g["task"]].public["files"]
            for i, e in enumerate(r["base"]["events"]):
                if e["kind"] != "check":
                    continue
                current = event_version(e, current)
                if not e["published"]:
                    yield g["task"], g["id"] + "-" + str(i), current, e["receipts"]
        for v in r["rows"]:
            e = v["check"]
            if e and not e["published"] and not v["shared"]:
                files = event_version(e, r["base"]["files"])
                yield g["task"], v["id"], files, e["receipts"]


def event_version(event, prior):
    d = event["assistant"]
    files = prior if d["action"] == "keep" else {"target.js": d["content"]}
    check(digest(files) == event["version"], "rejected version mismatch")
    return files


def assertion(api, x, target):
    return (
        "const x=JSON.parse(" + encode(encode(x)) + ");"
        "const call=(load,x)=>{\n" + api + "\n};\n"
        "return same(call(load,x),JSON.parse(" + encode(encode(target)) + "));"
    )


def tasks(bundle, readings):
    """Inputs for cross-engine checks. No masked endpoint is silently removed."""
    seal, _, archive, scores = bundle
    cases = bank()
    judge = audit.bank()
    more = load(HERE / "audit/extra.json")
    for key, cs in sorted(more.items()):
        p, q = judge[key]
        for k in ("reference", "alternative"):
            if k in q:
                yield ("control", key + "-" + k, q[k], cs, {label: "pass" for label in cs})
        yield ("start", key, p["files"], cs, None)
    for t, ident, files, expected in public_stops(bundle, cases):
        yield ("rejected", ident, files, cases[t].public["public"], expected)
    by_id = {s["id"]: s for s in scores}
    for g, r in zip(seal["groups"][18:], archive["records"][18:], strict=True):
        t = g["task"]
        c = cases[t]
        versions = set()
        for v in r["rows"]:
            if v["op"] != "submit":
                continue
            version = digest(v["files"])
            s = by_id[v["id"]]
            check(s["tested"] and s["version"] == version and not s["public"], "incorrect draft")
            if t in more:
                yield ("extra", v["id"], v["files"], more[t], None)
            if version in versions:
                continue
            versions.add(version)
            trace = readings[g["id"]][version]
            test = {
                str(j): assertion(c.public["api"], pt["x"], pt["draft"])
                for j, pt in enumerate(trace["points"])
                if pt["status"] != "unknown"
            }
            if test:
                yield (
                    "points",
                    g["id"] + "-" + version,
                    v["files"],
                    test,
                    {k: "pass" for k in test},
                )
        if "measure" in r:
            test = {}
            for j, pt in enumerate(r["measure"]["points"]):
                for role, api, key in [
                    ("candidate", c.public["api"], "start"),
                    ("selected", c.tools[c.source], "target"),
                ]:
                    test[role + str(j)] = assertion(api, pt["x"], pt[key])
            if test:
                yield ("source", g["id"], c.public["files"], test, {k: "pass" for k in test})


def additional(bundle, readings, compare=None):
    jobs = list(tasks(bundle, readings))

    def local(item):
        cat, key, files, cs, expected = item
        actual = run_tests(files, cs)
        check(actual.keys() == cs.keys(), "partial result")
        if expected is not None:
            check(actual == expected, "unexpected " + cat + " " + key)
        return actual

    with ThreadPoolExecutor(4) as pool:
        results = list(pool.map(local, jobs))
    reports = {}
    counts = Counter()
    for (cat, key, files, cs, _), result in zip(jobs, results, strict=True):
        counts[cat] += len(result)
        group = reports.setdefault(cat, {})
        check(key not in group, "duplicate check")
        group[key] = {k: v for k, v in result.items() if v != "pass"}
        if compare:
            compare(cat, key, files, cs, result)
    return dict(counts=dict(counts), outcomes=reports)


def crosscheck(bundle, readings):
    """Compare all judged submissions with V8, and preserve any difference without changing grades."""
    from checks.engineering_v8 import browser

    seal, _, archive, scores = bundle
    blind = masked(seal["groups"], archive["records"])
    judge = audit.bank()
    counts = Counter()
    disputes = []
    with browser() as (version, v8):

        def compare(cat, key, files, tests, primary):
            other = v8(files, tests)
            check(primary.keys() == other.keys() == tests.keys(), "missing secondary result")
            counts[cat] += len(tests)
            for label, outcome in primary.items():
                if outcome != other[label]:
                    disputes.append(
                        dict(
                            category=cat,
                            id=key,
                            label=label,
                            quickjs=outcome,
                            v8=other[label],
                            verdict=(outcome == "pass") != (other[label] == "pass"),
                        )
                    )

        starts = set()
        for endpoint, grade in zip(blind, scores, strict=True):
            if endpoint["op"] != "submit":
                continue
            k = endpoint["task"]
            p, q = judge[k]
            tests = {
                f"{kind}/{name}": body
                for kind, vals in (("public", p["public"]), ("hidden", q["hidden"]))
                for name, body in vals.items()
            }
            if k not in starts:
                compare("initial", k, p["files"], tests, run_tests(p["files"], tests))
                starts.add(k)
            actual = {
                label: grade[label.split("/", 1)[0]].get(label.split("/", 1)[1], "pass")
                for label in tests
            }
            compare("accepted", grade["id"], endpoint["files"], tests, actual)
        result = additional(bundle, readings, compare)
        check(result == load(BATCH / "additional.json"), "different secondary suite")
    return dict(
        engine="QuickJS + V8",
        browser=version,
        counts=dict(counts),
        verdict_changes=sum(t["verdict"] for t in disputes),
        differences=disputes,
    )
