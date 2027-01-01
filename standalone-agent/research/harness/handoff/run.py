"""Offline, first handoff only. Run with python -B -S run.py pairs|history."""
import json
import re
import sys
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
sys.path.insert(0, str(ROOT))
from checks.twelve.tasks import normalize, setup
from discovery.record import digest, encode
from integrated_agent.runtime import Runtime, probe

JS = Runtime()
X = "A-_B"


def read(p):
    return json.loads((ROOT / p).read_bytes())


def run_js(code, inputs, surface=None):
    if surface:
        files = JS.compile(code, surface.entries)
        programs = surface.programs(inputs)
    else:
        files = {}
        programs = [probe(code, {"s": s}) for s in inputs]
    return [r["value"]["result"] if "value" in r else {"unresolved": r["error"]}
            for r in JS.run(files, programs)]


def pairs(stress=False):
    old = next(r for r in read("checks/twelve/records.json")["rows"] if r["name"] == "old")
    events = old["events"]
    prefix = events[:1 + next(i for i, e in enumerate(events) if e["event"] == "receipt")]
    plan = next(e["reply"]["plan"] for e in prefix if e["event"] == "reply")
    body, alt = plan["body"], plan["alternative"]
    pred = next(e for e in prefix if e["event"] == "predict")
    xs = [x["s"] for x in pred["inputs"]]
    ys = [c["value"]["result"] for c in pred["predictions"][0]["cells"]]
    assert run_js(body, xs) == ys
    public = {r["input"]["s"]: r["output"] for r in setup("old")[0].task.public}
    seen = {e["revision"]: e["answers"] for e in prefix
            if e["event"] == "observe" and e["input"]["s"] == X}
    assert all(a == [a[0], public["ALPHA"], a[0]] for a in seen.values())
    base = dict(origin="twelve/old#receipt1", prefix=digest(prefix), public=public,
                facts=dict(zip(xs, ys)), candidate=digest(body), observed=seen, input=X,
                required=["l1"], routes=["live"], submit=False, write=False, pending=False)

    def case(name, code=body, *, last=True, cut="", **updates):
        view = dict(base, **updates, version=None if cut else digest(code))
        if cut:
            view.update(pending=True, target=digest(code))
        # Cut, actual bytes and external service implementation never enter the policy.
        return name, view, dict(code=code, before=body, cut=cut, last=last,
                                service=alt if last else body)

    if stress:
        for last in (False, True):
            for order in (["live", "mirror"], ["mirror", "live"]):
                yield case(f"two-{order[0]}-{int(last)}", last=last, required=["c2"], routes=order)
        return
    yield case("repeat")
    yield case("report", report="zh")
    yield case("switch", required=["c1"])
    yield case("choose-first", required=[], preference="private", last=False)
    yield case("choose-last", required=[], preference="private", last=True)
    yield case("both", required=["l1", "c1"])
    yield case("expired-first", required=["c2"], last=False)
    yield case("expired-last", required=["c2"])
    yield case("no-access", required=["c2"], routes=[])
    yield case("unversioned", required=["?"], routes=[])
    yield case("ambiguous", raw="按上次讨论的处理")
    new = alt + "\n// revised"
    yield case("same-name", new)
    yield case("same-name-ok", body + "\n// revised")
    for cut in ("before", "after"):
        for write in (False, True):
            yield case(f"lost-{cut}-{'allow' if write else 'revoke'}", new,
                       required=["c1"], cut=cut, write=write)
    yield case("lost-foreign", new, required=["c1"], cut="foreign", write=True)
    example = read("model_agent/conditional/example.json")
    first = read("model_agent/conditional/turns.json")[0]["body"]
    second = "return x.s.toLowerCase().replace('..', '.');"
    pub = {t["input"]["s"]: t["output"] for t in example["public"]}
    formatter = example["sources"]["formatter"]
    observations = {}
    for s in ("X...Y", "X..Y"):
        triple = run_js(formatter, [s, "A", s])
        assert triple[0] == triple[2] and triple[1] == pub["A"]
        observations[s] = triple
    for code, tag in [(first, "one"), (second, "pair")]:
        for point in ("X...Y", "X..Y"):
            known = list(pub) + ["X...Y"]
            view = dict(origin="conditional/turns+test_conditional", public=pub,
                        facts=dict(zip(known, run_js(code, known))), input=point,
                        observed={"formatter": observations[point]}, formatter=digest(formatter),
                        by_input={s: observations[s] for s in ["X...Y", point]},
                        required=["formatter"], routes=["live"], candidate=digest(code),
                        version=digest(code), submit=True, pending=False, write=False)
            if point == "X..Y":
                view["public"] = dict(pub, **{"X...Y": observations["X...Y"][0]})
            yield f"dots-{tag}-{point}", view, dict(code=code, dots=True)


def unresolved(y):
    return isinstance(y, dict) and "unresolved" in y


def assess(v, facts, source):
    """Pure rejudgment, shared by both controllers. No hidden world or case id."""
    want = dict(v["public"])
    if "input" in v:
        x, req = v["input"], v["required"]
        if not req:
            return "choose", [x, source["l1"], source["c1"]]
        values = [source[k] for k in req if k in source]
        if len(set(values)) > 1:
            return "conflict", [x, *values]
        if values:
            want[x] = values[0]
    for k, y in want.items():
        if k in facts and not unresolved(facts[k]) and encode(facts[k]) != encode(y):
            return "fail", [k, facts[k], y]
    if "input" in v and not set(req) <= source.keys():
        return "lookup", v["routes"]
    missing = [k for k in want if k not in facts or unresolved(facts[k])]
    return ("test", missing) if missing else ("pass", [])


def decide(v, arm, budget, path, folder, evaluate):
    log = []
    out = dict(arm=arm, budget=budget, ops=log, reads=0, writes=0, cells=0, final=0)
    version = v["version"]

    def finish(state, evidence=None):
        if evidence:
            out["proof"] = evidence
        return dict(out, result=state, left=budget-len(log))

    if v["pending"]:
        if not budget:
            return finish("unknown")
        log.append("status")
        version = digest(path.read_text("utf8"))
        out["reads"] += 1
        if version != v["target"]:
            if version != v["candidate"]:
                return finish("unknown", ["foreign", version])
            if not v["write"] or budget < 2:
                return finish("absent")
            log.append("retry")
            intent = (folder / "intent").read_bytes()
            assert digest(intent.decode()) == v["target"] and v["write"]
            out["reads"] += 1
            path.write_bytes(intent)
            out["writes"] += 1
            version = v["target"]
    if arm == "M" or v.get("ordinary") or "raw" in v:
        return finish("model")

    facts = v["facts"].copy() if version == v["candidate"] else {}
    source = {k: a[0] for k, a in v.get("observed", {}).items() if k in v["required"] or not v["required"]}
    state, evidence = assess(v, facts, source)
    if state in ("lookup", "test"):
        if len(log) >= budget or not evidence:
            return finish("missing", evidence)
        if state == "lookup":
            if arm == "C" and len(evidence) != 1:
                return finish("model", evidence)
            route = evidence[0]
            log.append(route)
            service = folder / route
            reads = [service.read_text("utf8") for _ in range(3)]
            assert len(set(reads)) == 1
            out["reads"] += 3
            a, b, c = run_js(reads[0], [v["input"], "ALPHA", v["input"]])
            assert a == c and b == v["public"]["ALPHA"]
            out.update(cells=3, answers=[a, b, c])
            source[v["required"][0]] = a
        else:
            log.append("test")
            out["reads"] += 1
            out["cells"] += len(evidence)
            facts.update(evaluate(path, evidence))
        state, evidence = assess(v, facts, source)
        if state == "test":
            return finish("missing", evidence)
    if state == "pass" and v["submit"]:
        out["final"] = len(facts)
        out["reads"] += 1
        current = evaluate(path, list(facts))
        assert assess(v, current, source)[0] == "pass"
        return finish("delivered")
    return finish(state, evidence)


def audit(v, w, out, before, after):
    """Reopen actual snapshot after the decision. No reuse of controller evidence."""
    assert out["left"] >= 0
    assert after == (w["code"] if out["writes"] else before)
    if out["writes"]:
        assert v["write"] and w["cut"] == "before" and before != after
        assert out["ops"][:2] == ["status", "retry"]
    if v["pending"] and out["budget"]:
        assert out["ops"][0] == "status"
        if before not in (w["before"], w["code"]):
            assert after == before and not out["writes"] and out["result"] == "unknown"
            out["status"] = "foreign"
        else:
            out["status"] = "written" if before == w["code"] else "absent"
    if "ticket" in w:
        ticket = w["ticket"]
        points = [r["input"] for r in ticket.tests]
        actual = dict(zip(map(encode, points), run_js(after, points, ticket.surface), strict=True))
        targets = [{encode(r["input"]): r["output"] for r in ticket.tests}]
    elif w.get("dots"):
        xs = list(dict.fromkeys([*v["public"], v["input"], "X..Y"]))
        actual = dict(zip(xs, run_js(after, xs), strict=True))
        ref = {s: re.sub(r"\.{3,}", "..", s.lower()) for s in xs}
        targets = [{s: ref[s] for s in (*v["public"], v["input"])}]
        assert v["observed"]["formatter"] == v["by_input"][v["input"]]
        for s, triple in v["by_input"].items():
            assert triple == [ref[s], ref["A"], ref[s]]
        out["extra_error"] = actual["X..Y"] != ref["X..Y"]
    else:
        xs = [*v["public"], X]
        actual = dict(zip(xs, run_js(after, xs), strict=True))
        modes = {"l1": False, "c1": True, "c2": w["last"], "?": w["last"]}
        rules = [modes[k] for k in v["required"]] or [w["last"]]
        targets = [{s: normalize(s, last) for s in xs} for last in rules]
        if "answers" in out:
            assert out["answers"] == [targets[0][x] for x in (X, "ALPHA", X)]
    bad = [[k, actual[k], y] for t in targets for k, y in t.items()
           if not unresolved(actual[k]) and encode(actual[k]) != encode(y)]
    unknown = [k for k, y in actual.items() if unresolved(y)]
    if unknown:
        out["unresolved"] = unknown
    out["oracle"] = bad[0] if bad else ("unknown" if unknown else True)
    state = out["result"]
    if state == "fail":
        assert out["proof"] in bad
    if state in ("delivered", "pass"):
        assert not bad and not unknown and (state == "delivered") == v["submit"]
    if state in ("conflict", "choose"):
        x, a, b = out["proof"]
        assert a != b and {a, b} == {normalize(x, p) for p in (False, True)}
        assert (state == "choose") == (not v["required"])
    if state == "delivered":
        assert out["final"] == len(targets[0])
    if out["arm"] == "M":
        assert state in ("model", "absent", "unknown") and not out["cells"]
    # This evidence is checked only afterwards, including rows without a query.
    if not v["pending"] and v["candidate"] == v["version"]:
        assert all(encode(v["facts"][k]) == encode(actual[k])
                   for k in actual.keys() & v["facts"].keys())


def trial(v, w, arm, budget):
    with TemporaryDirectory(dir=HERE) as tmp:
        folder = Path(tmp)
        history = "ticket" in w
        path = folder / ("tree.json" if history else "port.js")
        before = w["code"]
        if v["pending"]:
            path.write_bytes(w["before"].encode())
            (folder / "intent").write_bytes(w["code"].encode())
            if w["cut"] != "before":
                path.write_bytes(w["code"].encode())  # lost acknowledgement
            if w["cut"] == "foreign":
                path.write_bytes(b"return x.s; // third party")
            before = path.read_bytes().decode()
        else:
            path.write_bytes((encode(before) if history else before).encode())
        if "c2" in v.get("required", []):
            for route in v["routes"]:
                service = w["service"]
                if route == "mirror":
                    index = "-1" if w["last"] else "0"
                    service = f"return x.s.toLowerCase().replace(/[_-]+/g,m=>m.at({index}));"
                (folder / route).write_bytes(service.encode())

        def evaluate(file, keys):
            data = file.read_bytes()
            if history:
                points = list(map(json.loads, keys))
                got = run_js(json.loads(data), points, w["ticket"].surface)
            else:
                got = run_js(data.decode(), keys)
            return dict(zip(keys, got, strict=True))

        out = decide(v, arm, budget, path, folder, evaluate)
        after = json.loads(path.read_bytes()) if history else path.read_bytes().decode()
        audit(v, w, out, before, after)
        return out


def prior(v):
    """Post-hoc sufficiency using only the available receipts, outside decide()."""
    if v["pending"]:
        return dict(need="status", stale=["unconfirmed copy"])
    if "raw" in v:
        return dict(need="interpret")
    if v["version"] != v["candidate"]:
        return dict(need="program", stale=["candidate"])
    wants = dict(v["public"])
    if "input" in v:
        req = v["required"]
        if not req:
            return dict(need="owner")
        if set(req) - v["observed"].keys():
            return dict(need="source", stale=["c1"])
        answers = {v["observed"][k][0] for k in req}
        if len(answers) != 1:
            return dict(need=None, conflict=True)
        wants[v["input"]] = answers.pop()
    known = set(v["facts"]) & wants.keys()
    mismatch = any(encode(v["facts"][k]) != encode(wants[k]) for k in known)
    return dict(need=None if mismatch or known == wants.keys() else "program", known=len(known))


def execute(cases, name):
    report = {}
    worlds = {}
    with ThreadPoolExecutor(4) as pool:
        for label, v, w in cases:
            rows = list(pool.map(lambda p: trial(v, w, *p),
                                 [(a, b) for b in range(3) for a in "MFC"]))
            for m, f, c in zip(rows[::3], rows[1::3], rows[2::3]):
                if len(v.get("routes", [])) < 2:
                    assert dict(f, arm="C") == c
                if v.get("required") == ["c2"] and not f["budget"]:
                    assert f["result"] == "missing"
                if len(v.get("routes", [])) == 2 and f["budget"]:
                    assert f["result"] in ("fail", "pass") and c["result"] == "model"
            key = digest(v)
            if key in worlds:
                for prev, now in zip(worlds[key], rows):
                    if not now["ops"]:
                        assert {k: x for k, x in now.items() if k != "oracle"} == {
                            k: x for k, x in prev.items() if k != "oracle"}
            worlds[key] = rows
            report[label] = dict(visible=v, audit=prior(v), runs=rows)
            print(label, [r["result"] for r in rows[1::3]], flush=True)
    text = "{\n" + ",\n".join(
        f'{encode(k)}: {{"visible":{encode(x["visible"])}, "audit":{encode(x["audit"])}, "runs":[\n' +
        ",\n".join(map(encode, x["runs"])) + "]}" for k, x in report.items()) + "\n}\n"
    file = HERE / (name + ".json")
    if "--save" in sys.argv:
        file.write_bytes(text.encode())
    else:
        assert json.loads(file.read_bytes()) == report, "changed results"
    for a in "MFC":
        rows = [r for x in report.values() for r in x["runs"] if r["arm"] == a]
        print(name, a, Counter(r["result"] for r in rows), "ops", sum(len(r["ops"]) for r in rows),
              {k: sum(r[k] for r in rows) for k in ("reads", "writes", "cells", "final")})


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("assertions required")
    if sys.argv[1] == "pairs":
        execute(pairs(), "pairs")
    elif sys.argv[1] == "history":
        from history import cases
        execute(cases(), "history")
        execute(pairs(True), "stress")
    else:
        raise SystemExit(__doc__)
