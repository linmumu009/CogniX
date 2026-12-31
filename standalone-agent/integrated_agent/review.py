"""From change and public calls to probes, admissible findings, and bounded repair."""
from __future__ import annotations
from concurrent.futures import ThreadPoolExecutor
from itertools import combinations
from time import perf_counter_ns
from adjudication.mandate import facets
from discovery.record import digest, encode
from engineering.workspace import revision
from premise_agent.search import Search
from scope_agent.decision import settled
from .runtime import Invalid

CAP = 6


def interactions(search):
    """Combine two distinct supported interventions, changing one coordinate at a time."""
    groups = {}
    for p in search.candidates:
        if len(p["edits"]) == 1 and p["site"].count("/") == 1:
            groups.setdefault(p["control"], []).append(p)
    known = set(search.skip) | {encode(r["input"]) for r in search.candidates}
    for i, rows in groups.items():
        for left, right in combinations(rows, 2):
            a, b = [r["site"][1:] for r in (left, right)]
            if a == b or a not in left["input"] or b not in right["input"]:
                continue
            z = left["input"].copy()
            z[b] = right["input"][b]
            key = encode(z)
            if key not in known:
                known.add(key)
                yield search.describe(i, (a, b), z, "pair")


def select(ticket, base, files, kind, existing):
    inputs = [r["input"] for r in ticket.examples] + [r["input"] for r in existing]
    touched = [n for n in files if base[n] != files[n]]
    before, after = ["\n".join(snapshot[n] for n in touched) for snapshot in (base, files)]
    search = Search(ticket.job(), before, after, inputs)
    count = max(0, CAP - len(existing))
    if not count:
        return existing
    if kind == "fixed":
        return existing + search.choose("fixed", count, seed=10)
    if kind != "contrast":
        raise ValueError("unsupported review")
    rows = existing + search.choose("local", min(count, 4), seed=10)

    def coverage(x):
        return facets(tuple(encode(v) for _, v in sorted(x.items())))

    measured = set().union(*(coverage(x) for x in search.known + [r["input"] for r in rows]))
    candidates = [(r, coverage(r["input"]), digest(r["input"])) for r in interactions(search)]
    while len(rows) < CAP and candidates:
        winner = max(candidates, key=lambda v: (len(v[1] - measured), v[0]["broken"], v[2]))
        candidates.remove(winner)
        rows.append(winner[0])
        measured.update(winner[1])
    if len(rows) < CAP:
        rows += search.choose("local", CAP - len(rows), rows, seed=10)
    return rows


def expected(row):
    return {"value": {"result": row["output"]}}


def compact(cell):
    text = encode(cell)
    return cell if len(text) < 530 else text[:490] + "..."


def license_change(surface, x, old, new):
    """The narrow contract needs only published invariants, the broad one preserves other outputs.
    An explicit legacy clause or promise binds both. Disagreement alone cannot block.
    """
    changed = encode(old) != encode(new)
    stable = surface.compatible(x)
    output = new.get("value", {}).get("result")
    broken = {
        k: v
        for k, v in surface.promises.items()
        if not isinstance(output, dict) or k not in output or encode(output[k]) != encode(v)
    }
    if "error" in old:
        # No valid baseline. A named postcondition may still be independently testable.
        changed = False
    violations = 3 if broken or (changed and stable) else int(changed)
    return dict(verdict=settled(3, violations), legacy=stable, properties=broken, different=changed)


class Review:
    def __init__(self, ticket, base, runtime, parallel=True):
        self.ticket = ticket
        self.base = base
        self.runtime = runtime
        self.parallel = parallel
        self.events = []
        self.carry = []

    def paired(self, past, now, jobs):
        run = self.runtime.run
        if not self.parallel:
            return run(past, jobs), run(now, jobs)
        with ThreadPoolExecutor(max_workers=2) as pool:
            a = pool.submit(run, past, jobs)
            b = pool.submit(run, now, jobs)
            return a.result(), b.result()

    def inspect(self, files, mode):
        ticket = self.ticket
        surface = ticket.surface
        rt = self.runtime
        changed = [n for n in files if files[n] != self.base[n]]
        binding = digest([ticket.binding(), revision(self.base), revision(files)])
        event = dict(
            binding=binding,
            mode=mode,
            changed=changed,
            mandatory=[],
            probes=[],
            confirmation=[],
            cells=0,
        )
        self.events.append(event)
        try:
            current = rt.compile(files, surface.entries, changed)
        except Invalid as e:
            event["syntax"] = str(e)
            return dict(status="failed", syntax=str(e))
        records = ticket.tests
        actual = rt.run(current, surface.programs([r["input"] for r in records]))
        event["cells"] += len(actual)
        errors = []
        for r, got in zip(records, actual, strict=True):
            ok = encode(got) == encode(expected(r))
            event["mandatory"].append(dict(ok=ok, observation=digest(got)))
            if not ok:
                errors.append(dict(input=r["input"], want=r["output"], got=compact(got)))
        if errors:
            return dict(status="failed", failed=len(errors), evidence=errors[:3])
        if mode == "visible" and not self.carry:
            return dict(status="submitted")
        rows = (
            select(ticket, self.base, files, mode, self.carry) if mode != "visible" else self.carry
        )
        past = rt.compile(self.base, surface.entries)
        jobs = surface.programs([r["input"] for r in rows])
        start = perf_counter_ns()
        left, right = self.paired(past, current, jobs)
        event["pair_us"] = (perf_counter_ns() - start) // 1000
        event["cells"] += 2 * len(rows)
        candidates = []
        for i, (r, a, b) in enumerate(zip(rows, left, right, strict=True)):
            opinion = license_change(surface, r["input"], a, b)
            event["probes"].append(dict(**r, **opinion, before=digest(a), after=digest(b)))
            if opinion["verdict"] == "veto":
                candidates.append(i)
        if not candidates:
            return dict(status="submitted")
        # Independent re-execution and a known-good public control in fresh runtimes.
        c = ticket.legacy[0]
        repeat = surface.programs([c["input"]] + [rows[i]["input"] for i in candidates])
        r1, r2 = self.paired(past, current, repeat)
        event["cells"] += 2 * len(repeat)
        control = encode(r1[0]) == encode(r2[0]) == encode(expected(c))
        counterexamples = []
        for j, i in enumerate(candidates, 1):
            valid = (
                control
                and encode(r1[j]) == encode(left[i])
                and encode(r2[j]) == encode(right[i])
                and r2[j].get("error") in (None, "exception")
            )
            event["confirmation"].append(
                dict(
                    index=i,
                    confirmed=valid,
                    control=control,
                    repeated=[digest(r1[j]), digest(r2[j])],
                )
            )
            if valid:
                row = rows[i]
                if row not in self.carry:
                    self.carry.append(row)
                proof = event["probes"][i]
                need = proof["properties"] or compact(left[i])
                counterexamples.append(dict(input=row["input"], must=need, got=compact(right[i])))
        if not counterexamples and any(rows[i] in self.carry for i in candidates):
            return dict(status="failed", note="Previously confirmed case is unresolved.")
        if counterexamples:
            return dict(
                status="failed",
                green=True,
                confirmed=len(counterexamples),
                evidence=counterexamples[:3],
                note="Repair and recheck all prior obligations.",
            )
        return dict(status="submitted")
