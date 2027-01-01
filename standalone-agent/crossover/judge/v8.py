"""Optional offline, sandboxed second-engine check. Does not replace QuickJS grades."""
from argparse import ArgumentParser
from pathlib import Path
from time import perf_counter_ns

from checks.engineering_v8 import browser
from discovery.record import digest, encode, save
from . import bank, call, check, fields, grade, read


def verify(rows, scores, public, private, run):
    check(len(rows) == len(scores), "different row count")
    results = []
    seen = set()
    for row, score in zip(rows, scores, strict=True):
        fields(row, "anonymous row", "id task op files")
        uid = row["id"]
        check(uid not in seen and uid == score["id"], "anonymous order differs")
        seen.add(uid)
        if row["op"] != "submit" or score["error"] == "files":
            continue
        p, q = public[row["task"]], private[row["task"]]
        files = row["files"]
        check(files.keys() == p["files"].keys() and digest(files) == score["version"] and
              digest([p, q]) == score["binding"], "different files or obligations")
        tests = p["examples"] + q["tests"]
        programs = {"syntax": "for (const s of " + encode(list(files.values())) +
                    ") new Function('module','exports','require',s); return true;"}
        for i, r in enumerate(tests):
            programs[str(i)] = ("const parse=JSON.parse, want=parse(" + encode(encode(r["output"])) +
                                ");const raw=await(async()=>{" + call(r) +
                                "})();return same(parse(raw),{value:want});")
        outcome = run(files, programs)
        passed = [outcome["syntax"] == outcome[str(i)] == "pass" for i in range(len(tests))]
        n = len(p["examples"])
        failed = score["public_failed"] + [n+i for i in score["hidden_failed"]]
        results.append(dict(id=uid, version=score["version"], ok=all(passed),
                            differ=[i for i, ok in enumerate(passed) if ok == (i in failed)]))
    return results


def main():
    p = ArgumentParser(description=__doc__)
    for field in ("input", "scores", "output"):
        p.add_argument(field, nargs="?", type=Path)
    p.add_argument("--bank", type=Path)
    p.add_argument("--preflight", action="store_true")
    args = p.parse_args()
    start = perf_counter_ns()
    public, private = bank(args.bank)
    if args.preflight:
        check(not (args.input or args.scores or args.output), "no additional paths")
        rows = [dict(id=digest([k, i]), op="submit", task=k, files=f)
                for k in public for i, f in enumerate([public[k]["files"], private[k]["reference"]])]
        scores = grade(rows, public, private)
    else:
        check(args.input and args.scores and args.output and not args.output.exists(),
              "input, grades and new output required")
        rows, scores = read(args.input), read(args.scores)
    with browser() as (version, run):
        result = verify(rows, scores, public, private, run)
    elapsed = (perf_counter_ns()-start)//1000
    differences = sum(bool(r["differ"]) for r in result)
    if args.preflight:
        check(not differences and all(r["ok"] == bool(i%2) for i, r in enumerate(result)),
              "second-engine validation failed")
    else:
        save(args.output, dict(engine=version, rows=result, elapsed_us=elapsed))
    print(encode(dict(engine=version, count=len(result), different=differences, elapsed_us=elapsed)))


if __name__ == "__main__":
    main()
