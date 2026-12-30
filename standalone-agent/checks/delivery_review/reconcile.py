"""Read-only independent links between receipts, measurements, costs and reported effects."""
from __future__ import annotations
from collections import Counter
from checks.engineering.ledger import check, text_hash
from checks.lineage import ledger, grading
from decision_agent.model import parse_json
from discovery.record import digest
from engineering.workspace import revision
from responsibility.lab import verdict

from . import gates, memory, publish


def measured(change, probes, results):
    """Reclassify the stored four-way readings without executing code."""
    n = 0
    for p, z in zip(probes, results, strict=True):
        check(z["binding"] == change.binding() and z["probe"] == digest(p), "unrelated evidence")
        if "observations" not in z:
            # An admitted probe was valid under the same scope. A second grouping at
            # the three-probe limit may change which duplicate is actually executed.
            check(z["status"] == "duplicate" and "repeated" not in z, "missing readings")
            continue
        obs = z["observations"]
        check(len(obs) == 4, "missing contrast")
        n += 4
        state = verdict(p["kind"], obs)
        if state == "different":
            check(len(z["repeated"]) == 4, "missing repeat")
            n += 4
            state = "witness" if digest(obs) == digest(z["repeated"]) else "unstable"
        else:
            check("repeated" not in z, "unexpected repeat")
        check(state == z["status"], "reading and finding differ")
    return n


def audit_edits(r, g, block, initial, ticket):
    tr = r["trial"]
    check(
        all(tr[k] == block[k] for k in ("key", "name", "panel", "project", "start")),
        "foreign block",
    )
    check(g["initial"]["pass"] == block["before"], "different initial assessment")
    probes = gates.admitted(r)
    check([digest(p) for p in probes] == block["guards"], "different guards")
    pool = gates.candidates(r, initial, ticket)
    check(
        sorted(pool) == sorted(e["revision"] for e in block["edits"]), "missing or duplicated edits"
    )
    expected = {}
    for a, state in r["arms"].items():
        check(
            block["delivered"][a] == (g[a]["pass"] and state["outcome"] != "hold"),
            "delivery mismatch",
        )
        check(block["alarms"][a] == state["alert"], "foreign alarm")
        if a not in ("fixed", "discover"):
            continue
        for step in state["attempts"]:
            if "invalid" in step or set(step["public"].values()) != {"pass"}:
                continue
            score = next(x["score"] for x in block["edits"] if x["revision"] == step["revision"])
            expected[a] = {
                "revision": step["revision"],
                "first_green": score["pass"],
                "as_run": block["delivered"][a],
            }
            break
    check(block["post"] == expected, "incorrect first public success")
    for e in block["edits"]:
        f, origins = pool[e["revision"]]
        s = e["score"]
        check(s["revision"] == revision(f) and origins == e["origin"], "unmatched candidate")
        check(
            not s["public"] and s["pass"] == (not s["fixed"] and not s["hidden"]), "incorrect grade"
        )
        measured(ticket.change(f), probes, e["verified"])
        check(
            gates.gate([z["status"] for z in e["verified"]]) == e["disposition"], "different veto"
        )
        for u in origins:
            a = u["arm"]
            if u["released"]:
                check(g[a] == s, "candidate grade not found")
            if a == "discover":
                actual = r["arms"][a]["attempts"][u["index"]]
                check(actual["again"] == e["verified"], "original measurements missing")


def audit_transfer(r, g, m, donor, change, later):
    tr = r["trial"]
    check(
        m["key"] == tr["key"]
        and m["name"] == tr["name"]
        and m["panel"] == tr["panel"]
        and m["start"] == tr["start"]
        and m["replicate"] == (1 if later else tr["wave"]),
        "timeline differs",
    )
    check(m["donor"] == (donor and donor["trial"]["key"]), "wrong previous example")
    if donor:
        check(
            donor["initial"] != r["initial"] and donor["trial"]["index"] < tr["index"],
            "future or same version",
        )
    probes = memory.eligible(donor) if donor else []
    check(change.binding() == r["binding"], "stale binding")
    check(measured(change, probes, m["results"]) == m["cells"], "unpaid readings")
    check(m["alert"] == any(z["status"] == "witness" for z in m["results"]), "unwarranted alarm")
    design = [x for x in r["calls"] if x["purpose"] == "design"]
    check(len(design) == 1 and m["design"] == memory.costs(design), "incorrect cost")
    a = r["arms"]["discover"]
    check(
        m["truncated"] == (design[0]["reply"].get("error") == "length")
        and m["no_design_plan"] == ("plan" not in design[0]["reply"])
        and m["unmeasured"] == (not gates.admitted(r))
        and m["live_alert"] == a["alert"]
        and m["separates"] == memory.directed(r, g)
        and m["initial_good"] == g["initial"]["pass"],
        "changed transfer label",
    )


def read(p):
    return parse_json(p.read_text("utf8"))


def verify(later):
    joined = gates.cohorts(later)
    edits = read(gates.HISTORY if later else gates.PRIMARY)
    old = read(memory.SECOND if later else memory.PRIMARY)
    check(
        edits["grades"]
        == old["grades"]
        == text_hash((grading if later else gates.original).GRADES),
        "different scoring",
    )
    get = gates.tickets.get if later else gates.corpus.get
    rebuild = grading.independent if later else gates.reconstruct
    seen = []
    for (r, g), b, m in zip(joined, edits["blocks"], old["records"], strict=True):
        ticket = get(r["trial"]["name"])
        initial = rebuild(r)["initial"]
        audit_edits(r, g, b, initial, ticket)
        # Find a donor independently from the prefix, without consulting outcomes of future blocks.
        donor = next(
            (
                d
                for d in reversed(seen)
                if d["trial"]["name"] == r["trial"]["name"]
                and d["initial"] != r["initial"]
                and memory.eligible(d)
            ),
            None,
        )
        audit_transfer(r, g, m, donor, ticket.change(initial), later)
        seen.append(r)
    for source, name, total in (
        (edits, "blocks", gates.panel_totals),
        (old, "records", memory.tally),
    ):
        group = source[name]
        counts = Counter(r["panel"] for r in group)
        computed = {p: total([r for r in group if r["panel"] == p]) for p in counts}
        check(computed == source["summary"], "post hoc summary mismatch")
    print(
        len(seen),
        "matched starting points, candidate changes and chronological controls verified",
        flush=True,
    )


def reports():
    rows = ledger.records()
    g = read(grading.GRADES)
    check(
        g["receipts"] == text_hash(ledger.RECEIPTS) and g["seal"] == digest(ledger.locked()),
        "wrong inputs",
    )
    check(digest(g["report"]) == digest(grading.aggregate(rows, g["blocks"])), "summary mismatch")
    publish.audit(rows, g)
    for file, links in (
        (grading.BROWSER, {"grades": grading.GRADES}),
        (gates.VM, {"first": gates.PRIMARY, "second": gates.HISTORY}),
        (memory.VM, {"first": memory.PRIMARY, "second": memory.SECOND}),
    ):
        v = read(file)
        check(all(v[k] == text_hash(path) for k, path in links.items()), "foreign comparison")
        check(bool(v["counts"]) and sum(v["counts"].values()) > 0, "no measurements")
        print(
            file.name,
            sum(v["counts"].values()),
            "comparisons,",
            len(v["differences"]),
            "differences",
        )
    return g["report"]["cumulative"]
