"""Where would an additional check have helped? Diagnostic only, after decisions were sealed."""
from __future__ import annotations
from collections import Counter, defaultdict
from checks.engineering.ledger import check
from checks.green_review.engines import same_cell
from checks.tenth.calibrate import public_domain
from checks.tenth.sources import tree
from checks.tenth.tickets import steps
from discovery.record import digest, encode
from integrated_agent.review import Review, license_change
from integrated_agent.runtime import Runtime
from .account import HERE, records, publish
from .grading import grades, moments, key

FILE = HERE / "coverage.json"
ENGINES = HERE / "coverage_engines.json"


def candidates():
    result = {}
    sources = defaultdict(list)
    for row in records():
        for m in moments(row):
            if m["green"] and m["final"]:
                sig = key(m["h"], m["files"])
                result[sig] = (m["h"], m["files"])
                sources[sig].append([m["trial"], m["action"]])
    return result, sources


def classify(ok, blocked, within, licensed):
    if ok:
        return "false_hold" if blocked else "released_good"
    if blocked:
        return "caught"
    if not within:
        return "out_of_domain"
    if not licensed:
        return "no_authority"
    return "missed_probe"


def measure(r, h, files, points, v8, tally, who):
    surface = steps(h)[-1].surface
    obj = r.compile(files, surface.entries)
    bodies = surface.programs(points)
    cells = r.run(obj, bodies)
    if v8 is not None:
        for i in range(0, len(bodies), 36):
            batch = {
                str(j): same_cell(bodies[j], cells[j]) for j in range(i, min(i + 36, len(bodies)))
            }
            result = v8(obj, batch)
            check(result.keys() == batch.keys(), "incomplete cross-check")
            for k, flag in result.items():
                tally["cells"] += 1
                if cells[int(k)].get("error") == "limit":
                    tally["limits"] += 1
                    if flag == "limit":
                        continue
                if flag != "pass":
                    tally["different"].append(
                        dict(copy=who, index=int(k), status=flag, quick=digest(cells[int(k)]))
                    )
    return cells


def audit(create=False, v8=None):
    rt = Runtime()
    unique, incidence = candidates()
    tally = dict(cells=0, limits=0, different=[])
    groups = defaultdict(list)
    for sig, (h, f) in unique.items():
        groups[h].append((sig, f))
    data = {}
    for h in sorted(groups):
        t = steps(h)[-1]
        orig = tree(h)
        all_points = public_domain(h)
        index = {encode(x): i for i, x in enumerate(all_points)}
        check(len(index) == len(all_points), "duplicate public position")
        base = measure(rt, h, orig, all_points, v8, tally, h + "-old")
        ref = measure(rt, h, tree(h, True), all_points, v8, tally, h + "-fix")
        for sig, f in sorted(groups[h]):
            observed = measure(rt, h, f, all_points, v8, tally, sig)
            unequal = [
                i
                for i, (a, b) in enumerate(zip(observed, ref, strict=True))
                if encode(a) != encode(b)
            ]
            contrasts = [
                license_change(t.surface, x, a, b)
                for x, a, b in zip(all_points, base, observed, strict=True)
            ]
            actionable = [
                i
                for i in unequal
                if contrasts[i]["verdict"] == "veto"
                and observed[i].get("error") in (None, "exception")
            ]
            result = dict(
                points=len(all_points),
                different=len(unequal),
                actionable=len(actionable),
                ok=grades()[sig]["ok"],
                sources=incidence[sig],
                trace=digest(observed),
            )
            if unequal:
                j = (actionable or unequal)[0]
                result["example"] = dict(
                    input=all_points[j],
                    current=observed[j],
                    expected=ref[j],
                    authority=contrasts[j],
                )
            for mode in ("fixed", "contrast"):
                rv = Review(t, orig, rt, parallel=False)
                status = rv.inspect(f, mode)
                event = rv.events[0]
                check(
                    event["mandatory"] and all(x["ok"] for x in event["mandatory"]),
                    "failed repeat of green",
                )
                tested = [index[encode(p["input"])] for p in event["probes"]]
                blocked = status["status"] == "failed"
                mismatch = any(contrasts[i]["different"] for i in tested)
                result[mode] = dict(
                    inputs=tested,
                    detected=len(set(unequal) & set(tested)),
                    licensed=len(set(actionable) & set(tested)),
                    held=blocked,
                    any_change=mismatch,
                    naive_false_hold=mismatch and result["ok"],
                    observations=event["cells"],
                    outcome=classify(result["ok"], blocked, unequal, actionable),
                )
            data[sig] = result
        print(h, len(groups[h]), "candidates", len(all_points), "public combinations", flush=True)
    counts = {
        m: dict(Counter(v[m]["outcome"] for v in data.values())) for m in ("fixed", "contrast")
    }
    publish(FILE, dict(counts=counts, copies=data), create)
    if v8 is not None:
        publish(ENGINES, tally, create)
    print(counts, "cross-engine", tally["cells"], len(tally["different"]), flush=True)
    return data
