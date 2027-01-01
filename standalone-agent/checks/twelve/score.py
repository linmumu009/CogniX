"""Handwritten examples, kept out of acquisition, scored on two guest engines."""
from pathlib import Path
from checks.engineering.ledger import check
from checks.engineering_v8 import browser
from checks.green_review.engines import same_cell
from deliberation.loop import observed
from deliberation.work import ENTRY, API, module
from discovery.record import save, load, encode, digest
from engineering.workspace import revision
from integrated_agent.runtime import Invalid, Runtime, probe
from .tasks import setup

GRADES = Path(__file__).with_name("grades.json")
# Each tuple gives input, first separator, last separator.
KEYS = [
    ("", "", ""), ("N7", "n7", "n7"), ("---", "-", "-"), ("___", "_", "_"),
    ("z-__z", "z-z", "z_z"), ("g_--h", "g_h", "g-h"),
    ("-_a", "-a", "_a"), ("_-9", "_9", "-9"),
    ("0_-", "0_", "0-"), ("N-_", "n-", "n_"),
    ("_-_X-_-", "_x-", "_x-"), ("R0_---x-__Y", "r0_x-y", "r0-x_y"),
    ("--__9__--", "-9_", "_9-"), ("q--_t-__Q__", "q-t-q_", "q_t_q_"),
    ("_0-12___Q", "_0-12_q", "_0-12_q"), ("9" * 30 + "-_", "9" * 30 + "-", "9" * 30 + "_"),
]
FIELDS = [
    ("", [""]), ("|", ["", ""]), ("||", ["|"]), ("|||", ["", "|"]),
    ("||||", ["||"]), ("|||||", ["", "||"]), ("n|||0", ["n", "|0"]),
    ("|||8", ["", "|8"]), ("g|||", ["g", "|"]), ("|v|||b|", ["", "v", "|b", ""]),
    ("j|||||k", ["j", "||k"]), ("0||a|||b||", ["0|a", "|b|"]),
    ("||B|q||y", ["|B", "q|y"]), ("b|||c|||d", ["b", "|c", "|d"]),
    ("N" * 29 + "|||", ["N" * 29, "|"]), ("||||||", ["|||"]),
]


def extra(name, seen):
    pairs = FIELDS if name == "fields" else [(s, b if name == "new" else a) for s, a, b in KEYS]
    return [dict(input={"s": s}, output=y) for s, y in pairs if s not in seen]


def judge(rt, v8, code, tests):
    programs = [probe(API, r["input"]) for r in tests]
    expected = [observed(r["output"]) for r in tests]
    try:
        compiled = rt.compile(module(code), [ENTRY])
    except Invalid:
        return {"ok": False, "invalid": True}
    got = rt.run(compiled, programs)
    flags = v8(compiled, {str(i): same_cell(p, expected[i]) for i, p in enumerate(programs)})
    quick = [i for i, (x, y) in enumerate(zip(got, expected, strict=True)) if encode(x) != encode(y)]
    chrome = [i for i in range(len(tests)) if flags[str(i)] != "pass"]
    return dict(ok=not quick and not chrome, quick=quick, chrome=chrome)


def assess(row, rt, v8):
    name, calls, result = row["name"], row["calls"], row["result"]
    events = row["events"]
    plans = [c["reply"].get("plan") or {} for c in calls]
    public = list(setup(name)[0].task.public)
    seen = {r["input"]["s"] for r in public}
    for p in plans:
        if isinstance(p.get("inputs"), list):
            seen.update(s for s in p["inputs"] if isinstance(s, str))
    conflict = name == "both"
    held = [] if conflict else extra(name, seen)
    check(conflict or held, "no withheld cases")
    variants = {revision(module(code)): code for p in plans for code in
                (p.get("body"), p.get("alternative")) if isinstance(code, str) and code}
    primary = plans[0].get("body")
    first = revision(module(primary)) if isinstance(primary, str) and primary else None
    # Only a first-round receipt can license the simple selector.
    receipt = next((e for e in events if e["event"] == "receipt"), {})
    simple = None
    if receipt.get("observations"):
        simple = next((c["version"] for c in receipt["candidates"] if not c["failures"]), None)
    final = result["delivery"]["version"] if result["submitted"] else None
    tests = public + held
    grades = {v: judge(rt, v8, code, tests) for v, code in variants.items()} if not conflict else {}

    def outcome(version):
        if not version:
            return "correct_hold" if conflict else "missed"
        check(version in variants, "unknown version")
        return "wrong" if conflict or not grades[version]["ok"] else "pass"

    versions = dict(first=first, simple=simple, final=final)
    outcomes = {k: outcome(v) for k, v in versions.items()}
    return dict(name=name, decisions=outcomes, versions=versions,
                regression=outcomes["first"] == "pass" and outcomes["final"] == "wrong",
                held=held, grades=grades, reason=result["reason"],
                calls=len(calls), lookups=result["lookups"], credits=result["spent"],
                tokens=sum(c["reply"].get("total_tokens", 0) for c in calls),
                model_ms=sum(c["reply"].get("ms", 0) for c in calls))


def score(record, create):
    rt = Runtime()
    with browser() as (version, v8):
        rows = [assess(r, rt, v8) for r in record["rows"]]
    data = dict(record=digest(record), rows=rows)
    if create:
        save(GRADES, dict(chrome=version, **data))
    else:
        old = load(GRADES)
        old.pop("chrome")
        check(digest(data) == digest(old), "grade drift")
    for r in rows:
        print(r["name"], r["decisions"], len(r["held"]), "held out")
    print("scored", version, digest(data))
