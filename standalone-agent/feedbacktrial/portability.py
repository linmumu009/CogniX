"""Post-lock engine diagnostics. Compare fixed inputs without revising paid decisions."""

from collections import Counter
from discovery.record import digest, encode, load
from . import audit
from .campaign import retain
from .challenge import check_program, inventory
from .confirm import assertion, inputs, public_stops
from .design import BATCH, HERE, TASKS, bank, check


def block(api, chunk, wanted):
    # Same 32-input boundary as challenge.check_program. Only the harness sees the targets.
    return (
        "const ps=JSON.parse(" + encode(encode(chunk)) + ");\n"
        "const call=(load,x)=>{\n" + api + "\n};\n"
        "const out=[];for(const p of ps){try {const actual=call(load,p.x); "
        "out.push(same(actual,p.target)?'ok':'diff');} catch {out.push('error')}} "
        "return same(out," + encode(wanted) + ");"
    )


def compare_statuses(run, files, api, items, wanted):
    check(len(items) == len(wanted) and "unknown" not in wanted, "no decision to compare")
    batches = {
        str(i): block(api, items[i : i + 32], wanted[i : i + 32]) for i in range(0, len(items), 32)
    }
    results = run(files, batches)
    # Split any discrepancy to identify precisely which single calls differ between engines.
    changed, instabilities = {}, []
    for start, status in results.items():
        if status == "pass":
            continue
        check(status == "mismatch", "inconclusive guest")
        indexes = range(int(start), min(len(items), int(start) + 32))
        tests = {str(i): assertion(api, items[i]["x"], items[i]["target"]) for i in indexes}
        verdicts = run(files, tests)
        initial = len(changed)
        for i, value in verdicts.items():
            check(value in ("pass", "mismatch", "exception"), "inconclusive individual input")
            state = {"pass": "ok", "mismatch": "diff", "exception": "error"}[value]
            if wanted[int(i)] != state:
                changed[i] = state
        if len(changed) == initial:
            instabilities.append(int(start))
    return dict(n=len(items), signature=digest(wanted), changed=changed, unstable=instabilities)


def replicate(bundle, data):
    from checks.engineering_v8 import browser

    cases = bank("tv")
    seal, _, archive, _ = bundle
    extra = load(BATCH / "unseen.json")
    check(extra["bank"] == digest(data), "inventory differs")
    check(not any(x["omitted"] for x in extra["outcomes"].values()), "matrix needs a mask")
    programs = {}
    for g, r in zip(seal["groups"], archive["records"], strict=True):
        for v in r.get("rows", []):
            item = extra["outcomes"].get(v["id"])
            if item is None:
                continue
            key = (g["task"], digest(v["files"]))
            check((item["task"], item["version"]) == key, "mismatched draft")
            programs.setdefault(key, (v["files"], item))
    check(len(programs) == extra["versions"], "missing programs")
    sources, outputs, declined, witnesses = {}, {}, {}, {}
    with browser() as (version, run):
        for t, items in data.items():
            c = cases[t]
            ref = load(TASKS[t[0]] / "private.json")[t]["reference"]
            for role, files, api in [
                ("source", c.public["files"], c.tools[c.source]),
                ("reference", ref, c.public["api"]),
            ]:
                sources[t + "-" + role] = compare_statuses(
                    run, files, api, items, ["ok"] * len(items)
                )
        for (t, h), (files, item) in programs.items():
            c = cases[t]
            observed = check_program(c, files, data[t])
            check(
                observed.count("diff") == item["differences"]
                and observed.count("error") == item["errors"],
                "raw status drift",
            )
            result = compare_statuses(run, files, c.public["api"], data[t], observed)
            outcomes = observed.copy()
            for i, value in result["changed"].items():
                outcomes[int(i)] = value
            key = t + "-" + h
            outputs[key] = dict(
                **result, primary=dict(Counter(observed)), other=dict(Counter(outcomes))
            )
            if item["first"]:
                w = item["first"]
                x = w["x"]
                tests = {
                    "source": assertion(c.tools[c.source], x, w["target"]),
                    "actual": assertion(c.public["api"], x, w["target"]),
                }
                actual = run(files, {"actual": tests["actual"]})
                expected = run(c.public["files"], {"source": tests["source"]})
                witnesses[key] = dict(index=w["index"], **actual, **expected)
        # V8 public passes on previously rejected proposals cannot create new model actions.
        changed = {
            d["id"]
            for d in load(BATCH / "engines.json")["differences"]
            if d["category"] == "rejected" and d["verdict"]
        }
        judge = audit.bank()
        secondary = load(HERE / "audit/extra.json")
        for t, identity, files, _ in public_stops(bundle, bank()):
            if identity not in changed:
                continue
            p, q = judge[t]
            tests = {
                section + "/" + k: v
                for section, part in [
                    ("public", p["public"]),
                    ("hidden", q["hidden"]),
                    ("extra", secondary[t]),
                ]
                for k, v in part.items()
            }
            main = run(files, tests)
            checks = compare_statuses(run, files, p["api"], data[t], ["ok"] * len(data[t]))
            declined[identity] = dict(task=t, version=digest(files), results=main, pressure=checks)
        check(set(declined) == changed, "rejected proposals not accounted for")
    return dict(
        browser=version,
        bank=digest(data),
        sources=sources,
        outputs=outputs,
        witnesses=witnesses,
        declined=declined,
    )


def validate(result, extra):
    check(result["bank"] == extra["bank"], "different bank")
    keys = {x["task"] + "-" + x["version"] for x in extra["outcomes"].values()}
    check(result["outputs"].keys() == keys, "incomplete version coverage")
    for row in extra["outcomes"].values():
        key = row["task"] + "-" + row["version"]
        probe = result["outputs"][key]
        check(
            probe["n"] == row["n"]
            and probe["primary"].get("diff", 0) == row["differences"]
            and probe["primary"].get("error", 0) == row["errors"],
            "pressure count drift",
        )
        check(bool(row["first"]) == (key in result["witnesses"]), "missing example")
    for name in ("sources", "outputs"):
        items = result[name].values()
        print(
            name,
            len(items),
            sum(a["n"] for a in items),
            "changes",
            sum(len(a["changed"]) for a in items),
            "unstable",
            sum(len(a["unstable"]) for a in items),
            flush=True,
        )
    print(
        "rejected", len(result["declined"]), "first failures", len(result["witnesses"]), flush=True
    )


def verify(bundle, data, build=False):
    results = replicate(bundle, data)
    path = BATCH / "portability.json"
    if build:
        retain(path, results)
    saved = load(path)
    check(dict(results, browser=saved["browser"]) == saved, "cross-engine diagnostic changed")
    validate(saved, load(BATCH / "unseen.json"))


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--freeze", action="store_true")
    verify(inputs(), inventory(), build=parser.parse_args().freeze)
