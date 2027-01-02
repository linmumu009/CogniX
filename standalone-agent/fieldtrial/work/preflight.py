"""Read-only check of six fixed copies, with all JS executed by the isolated guest."""
from __future__ import annotations

import json
from pathlib import Path
import sys

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1]))
sys.path.insert(0, str(HERE))
from engineering.runner import failures, run_tests
from ports import SOURCES, originals, port


def require(condition, message):
    if not condition:
        raise ValueError(message)


def main():
    public, private = (json.loads((HERE / name).read_bytes()) for name in ("public.json", "private.json"))
    ids = {f"a{i}" for i in range(1, 7)}
    require(set(public) == set(private) == set(SOURCES) == ids, "task identifiers")
    require(len({x["repo"] for x in SOURCES.values()}) == 6, "repository reuse")
    totals = [0, 0]
    for key in sorted(ids):
        pub, hidden = public[key], private[key]
        raw = originals(key)
        require(set(pub) == {"goal", "files", "public"} and pub["goal"].strip(), key + " public shape")
        require(hidden["expected"] == "submit", key + " disposition")
        old, fixed = pub["files"], hidden["reference"]
        for files, side in ((old, "before"), (fixed, "after")):
            require(files == {"target.js": port(key, raw, side)}, key + " source mismatch " + side)
            require(400 <= len(files["target.js"]) <= 9000, key + " source size")
        a, b = pub["public"], hidden["hidden"]
        require(len(a) >= 2 and len(b) >= 5 and a.keys().isdisjoint(b), key + " check counts")
        cases = {**a, **b}
        require(len(set(cases.values())) == len(cases), key + " duplicate check")
        require(all(body.startswith("const fn = load('target.js');") for body in cases.values()), key + " loader")
        cases["_load"] = "return typeof load('target.js') === 'function';"
        initial, positive = (run_tests(files, cases) for files in (old, fixed))
        require(initial.pop("_load") == "pass", key + " initial loader")
        require(not failures(positive), f"{key} reference failures {failures(positive)}")
        require(set(initial.values()) <= {"pass", "mismatch", "exception"}, key + " indeterminate baseline")
        counts = [sum(initial[name] != "pass" for name in group) for group in (a, b)]
        require(all(counts), key + " lacks a separating check in one set")
        totals[0] += len(a)
        totals[1] += len(b)
        print(f"{key}  initial failed public {counts[0]}/{len(a)}, hidden {counts[1]}/{len(b)}"
              f"  reference passed {len(initial)}/{len(initial)}"
              f"  chars {len(old['target.js'])}/{len(fixed['target.js'])}")
    print(f"Checked {len(ids)} repository pairs, {totals[0]} public + {totals[1]} hidden, plus loader controls.")


if __name__ == "__main__":
    main()
