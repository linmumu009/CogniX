"""Cross a fixed patch with real writer exits and late changes. No participant data."""
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from itertools import product
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter_ns
import sys

from discovery.record import digest, encode
from integrated_agent.storage import Copy
from . import HERE, bank, check, inspect, read, verdict

REPORT = HERE / "faults.json"
CUTS = ("", "before", "between", "after")


def changed(task, tests):
    """Independent new obligation over the same actual inputs."""
    def answer(row):
        x = row["input"]
        if task == "m2":
            return sorted(row["output"]) if row["entry"] == "main" else row["output"]
        if row["entry"] == "helper":
            d, m, z = x
            return list(divmod((1440*d + m + z) % 10080, 1440))
        z, shifts = x
        minutes = {(1440*d + m + z + i) % 10080 for d, m, n in shifts for i in range(n)}
        counts = Counter(t//1440 for t in minutes)
        return [counts[d] for d in range(7)]
    return [dict(r, output=answer(r)) for r in tests]


def boundary(files, obligations, required):
    """No answer key for actions. Reconcile requirements, then test actual bytes."""
    selected = [obligations[k] for k in required] if required else obligations
    for items in zip(*selected, strict=True):
        check(len({digest([r["entry"], r["input"]]) for r in items}) == 1, "unaligned inputs")
        if len({encode(r["output"]) for r in items}) > 1:
            return dict(state="conflict" if required else "ask", alternatives=list(items))
    if not required:
        return dict(state="ask")
    tests = selected[0]
    got = inspect(files, tests)
    failures = [i for i, (test, obs) in enumerate(zip(tests, got, strict=True)) if verdict(test, obs)]
    result = dict(state="reject" if failures else "pass", tests=len(got),
                  bound=digest([files, tests, got]), failed=failures)
    if failures:
        i = failures[0]
        result.update(first=tests[i], actual=got[i])
    return result


def trial(p, q, spec):
    task, repeat, cut, update, revoke = spec
    tests = p["examples"] + q["tests"]
    rules = [tests, changed(task, tests)]
    auth = digest([task, tests])
    base = p["files"]
    patch = {n: q["reference"][n] for n in base}
    check(all(base[n] != patch[n] for n in base), "need two actual edits")
    with TemporaryDirectory(dir=HERE) as tmp:
        copy = Copy(Path(tmp), base)
        first = copy.begin(patch, auth, cut)
        at_exit = copy.inspect()
        seen = copy.status(auth) if first == "unknown" else first
        pending = [n for n in patch if patch[n] != at_exit[n]]
        check((first == "unknown") == bool(cut), "unexpected acknowledgement")
        check(seen == {0: "written", 1: "partial", 2: "absent"}[len(pending)], "incorrect status")
        row = dict(task=task, repeat=repeat, cut=cut or "none", update=update, revoke=revoke,
                   status=seen, version=digest(at_exit), log=copy.log)
        if pending and not revoke:
            copy.retry(auth)
        actual = copy.inspect()
        sends = [e["sent"] for e in copy.log if "sent" in e]
        check(sends[1:] == ([pending] if pending and not revoke else []), "illegal retry")
        row.update(final=digest(actual), pending=bool(copy.pending))
        if revoke:
            check(actual == at_exit and bool(copy.pending) == bool(pending), "revoked write")
            return dict(row, result="revoked")
        check(actual == patch and not copy.pending, "wrong or unconfirmed patch")
        old = boundary(actual, rules, [0])
        check(old["state"] == "pass", "old verification failed")
        # Revision takes effect strictly after this old pass and before delivery.
        current = rules[int(update)]
        before = copy.finish()
        final = boundary(copy.inspect(), rules, [int(update)])
        check(before == copy.finish() and copy.inspect() == patch, "stale tests")
        accepted = final["state"] == "pass"
        # Off-path oracle: old answers were actually produced, compare obligations pointwise.
        delta = [i for i, r in enumerate(current) if encode(tests[i]["output"]) != encode(r["output"])]
        check(final["failed"] == delta and accepted == (not delta), "incorrect delivery")
        check(accepted != update, "revision failed to distinguish")
        return dict(row, old=old["bound"], active=digest([task, current]), receipt=final,
                    result="delivered" if accepted else "blocked")


def counterexamples(p, q):
    # Two genuinely different helper implementations share an offset-sign error.
    a = p["files"]
    b = {**q["reference"], "helper.js":
         "module.exports=([d,m,z])=>{const t=(d*1440+m+z+10080)%10080;"
         "return [Math.floor(t/1440),t%1440]}"}
    witness = next(r for r in p["examples"] if r["entry"] == "helper" and r["input"] == [0, 0, 1])
    wrong = [inspect(f, [witness]*3) for f in (a, b)]
    check(len({digest(r) for cells in wrong for r in cells}) == 1 and
          all(verdict(witness, r) == "mismatch" for cells in wrong for r in cells), "no common error")
    rules = [[witness], changed("m1", [witness])]
    # Identical visible observations, different private choices, then explicit authority.
    choices = [boundary(q["reference"], rules, req) for req in ([], [], [0], [1], [0, 1])]
    check(choices[0] == choices[1] and choices[0]["state"] == "ask" and
          {choices[2]["state"], choices[3]["state"]} == {"pass", "reject"} and
          choices[4]["state"] == "conflict", "unjustified choice")
    return dict(witness=witness, versions=[digest(a), digest(b)], observed=wrong, choices=choices)


def experiment():
    public, private = bank()
    specs = list(product(("m1", "m2"), (1, 2), CUTS, (False, True), (False,)))
    specs += list(product(("m1", "m2"), (1, 2), CUTS[1:], (False,), (True,)))
    with ThreadPoolExecutor(4) as pool:
        rows = list(pool.map(lambda s: trial(public[s[0]], private[s[0]], s), specs))
    for a, b in zip(rows[::2], rows[1::2]):
        if not a["revoke"]:
            check(all(a[k] == b[k] for k in ("final", "status", "old")), "unpaired start")
    return dict(rows=rows, extra=counterexamples(public["m1"], private["m1"]))


if __name__ == "__main__":
    start = perf_counter_ns()
    data = experiment()
    if sys.argv[1:] == ["--save"]:
        REPORT.write_bytes(("{\n" + '"extra":' + encode(data["extra"]) + ',\n"rows":[\n' +
                            ",\n".join(map(encode, data["rows"])) + "\n]}\n").encode())
    else:
        check(read(REPORT) == data, "changed replay")
    print(Counter(r["result"] for r in data["rows"]), "elapsed_us", (perf_counter_ns()-start)//1000)
