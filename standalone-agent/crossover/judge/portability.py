"""Offline sensitivity check. No sealed scores or caller identities are read."""
from argparse import ArgumentParser
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from time import perf_counter_ns

from discovery.record import encode, save
from . import ENGINE, HERE, bank, call, check, grade, read, verdict


# Use the original guest implementation, inside the same isolated QuickJS engine.
# The lookup is changed before './' is stripped so bare package names stay invalid.
SOURCE = (HERE.parents[1] / "engineering/guest.cjs").read_text("utf8")
GUEST = SOURCE[SOURCE.index("function guest("):SOURCE.index("function one(")]
MARK = "if (key.startsWith('./'))"
check(GUEST.count(MARK) == 1, "unexpected guest loader")
HOOK = """
    if ((key === './main' || key === './helper') && allowed.includes(key.slice(2) + '.js')) {
      hit |= key === './main' ? 1 : 2;
      if (suffix) key += '.js';
    }
    """


def run(files, tests, suffix, trace=False):
    # No edits to candidate strings, no extra modules and no host require().
    # Traces are separate calls so they cannot change the primary observation limit.
    header = ("let hit=0; const suffix=" + encode(suffix) + ";\n" +
              GUEST.replace(MARK, HOOK + MARK) + "\nconst sources=JSON.parse(" +
              encode(encode(files)) + ");\n")
    jobs = []
    for r in tests:
        code = "await guest(sources," + encode(call(r)) + ");"
        if trace:
            code = "try {" + code + "} catch {} return JSON.stringify(hit);"
        else:
            code = "return " + code
        jobs.append(header + code)
    return ENGINE.run(files, jobs)


def flags(public_failed, hidden_failed):
    ok = not (public_failed or hidden_failed)
    return dict(ok=ok, submitted=not public_failed, correct=ok,
                public_failed=public_failed, hidden_failed=hidden_failed)


def evaluate(files, tests, split, suffix):
    cells = run(files, tests, suffix)
    errors = [verdict(r, c) for r, c in zip(tests, cells, strict=True)]
    failed = [i for i, e in enumerate(errors) if e]
    return flags([i for i in failed if i < split], [i-split for i in failed if i >= split]), errors


def diagnose(rows, public, private):
    # Frozen grader owns validation, syntax including unused files, and the baseline.
    original = grade(rows, public, private)

    def compare(pair):
        row, base = pair
        strict = {k: base[k] for k in ("ok", "submitted", "correct", "public_failed", "hidden_failed")}
        out = dict(id=row["id"], version=base["version"], binding=base["binding"],
                   original=strict, compatible=strict, original_error=base["error"],
                   changed=False, submitted_changed=False, cases=[])
        if row["op"] != "submit":
            return dict(out, reason=row["op"])
        if base["error"] in ("syntax", "files"):
            return dict(out, reason=base["error"])

        k, files = row["task"], row["files"]
        examples = public[k]["examples"]
        tests = examples + private[k]["tests"]
        n = len(examples)
        portable, errors = evaluate(files, tests, n, True)
        out.update(compatible=portable, changed=strict["ok"] != portable["ok"],
                   submitted_changed=strict["submitted"] != portable["submitted"],
                   compatible_error=next((e for e in errors if e), ""))
        if portable == strict:
            return dict(out, reason="same_pass_flags")

        # Repeat both modes through the identical wrapper before attributing a change.
        control, before = evaluate(files, tests, n, False)
        replay, after = evaluate(files, tests, n, True)
        stable = control == strict and replay == portable
        indices = sorted(set(strict["public_failed"]) ^ set(portable["public_failed"]))
        indices += [n+i for i in sorted(set(strict["hidden_failed"]) ^ set(portable["hidden_failed"]))]
        hits = run(files, [tests[i] for i in indices], True, trace=True)
        for i, h in zip(indices, hits, strict=True):
            mask = h.get("value", 0)
            aliases = [s for bit, s in ((1, "./main"), (2, "./helper")) if mask & bit]
            stable = stable and bool(aliases) and before[i] != "limit" and after[i] != "limit"
            out["cases"].append(dict(scope="public" if i < n else "hidden",
                                     index=i if i < n else i-n, aliases=aliases,
                                     control=before[i] or "pass", replay=after[i] or "pass"))
        out["control_matches"] = control == strict
        out["replay_matches"] = replay == portable
        return dict(out, reason="relative_js_suffix" if stable else "unconfirmed_difference")

    with ThreadPoolExecutor(max_workers=4) as pool:
        return list(pool.map(compare, zip(rows, original, strict=True)))


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--bank", type=Path)
    args = parser.parse_args()
    check(not args.output.exists(), "diagnostics require a new output path")
    start = perf_counter_ns()
    data = diagnose(read(args.source), *bank(args.bank))
    save(args.output, data)
    print(encode(dict(rows=len(data), changed=sum(r["changed"] for r in data),
                      submitted_changed=sum(r["submitted_changed"] for r in data),
                      uncertain=sum(r["reason"] == "unconfirmed_difference" for r in data),
                      elapsed_us=(perf_counter_ns()-start)//1000)))


if __name__ == "__main__":
    main()
