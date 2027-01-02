"""Reproduce the anonymous grades before opening the allocation key. Secondary checks stay separate."""
import argparse
from concurrent.futures import ThreadPoolExecutor

from discovery.record import digest, load, save
from engineering.runner import run_tests, failures
from .campaign import BLIND, ANCHOR, RECORDS, locked, account
from .contract import HERE, BATCH, LIVE, check
from .judge import _grade, grade

PRIMARY = BATCH / "scores.json"
K_SCORES = BATCH / "calibration.json"
CLOSED = BATCH / "scoring.json"
EXT = BATCH / "extended.json"
SHADOW = BATCH / "shadow.json"


def publish(path, value, create):
    if create and not path.exists():
        save(path, value)
    check(load(path) == value, "changed result " + path.name)


def bind(rows, scores):
    check(len({r["id"] for r in rows}) == len(rows) == len(scores), "duplicate ID")
    for r, s in zip(rows, scores, strict=True):
        check(
            r["id"] == s["id"]
            and r["task"] == s["task"]
            and r["op"] == s["op"]
            and digest(r) == s["input"]
            and (digest(r["files"]) if r["op"] == "submit" else None) == s["version"],
            "blind input differs",
        )
        if s["public"] or s["invalid_files"]:
            raise ValueError("release gate and independent public check disagree")


def grade_anchors(rows):
    p, h = [load(HERE / "anchor" / (f + ".json")) for f in ("public", "private")]
    tasks = {k: (p[k], h[k]) for k in p}
    check(len(tasks) == 4 and len(rows) == 8, "anchor count")
    for pub, q in tasks.values():
        tests = {**pub["public"], **q["hidden"]}
        check(
            not failures(run_tests(q["reference"], tests))
            and failures(run_tests(pub["files"], tests)),
            "anchor controls",
        )
    return _grade(rows, tasks)


def primary(create=False):
    # Inputs were exported from an exact replay in a different process. No model or arm here.
    main, anchors = load(BLIND), load(ANCHOR)
    check(len(main) == 168 and len(anchors) == 8, "incomplete export")
    for rows, fn, path in ((main, grade, PRIMARY), (anchors, grade_anchors, K_SCORES)):
        scores = fn(rows)
        bind(rows, scores)
        publish(path, scores, create)
    seal = dict(
        rows=digest(main),
        anchors=digest(anchors),
        scores=digest(load(PRIMARY)),
        calibration=digest(load(K_SCORES)),
    )
    publish(CLOSED, seal, create)
    print("anonymous primary scores", len(main), len(anchors), digest(seal))


def verified():
    """Bind the sealed anonymous inputs, grades and allocation key in a single check."""
    from .engine import anonymous

    receipt = load(CLOSED)
    s = locked()
    records = load(RECORDS)
    account(s, records)
    rows = anonymous(s["groups"], records["records"])
    a = [r for r in rows if not r["task"].startswith("k")]
    k = [r for r in rows if r["task"].startswith("k")]
    main, anchors = load(PRIMARY), load(K_SCORES)
    check(
        receipt
        == dict(
            rows=digest(a), anchors=digest(k), scores=digest(main), calibration=digest(anchors)
        ),
        "primary registration mismatch",
    )
    bind(a, main)
    bind(k, anchors)
    return s, records, rows, {g["id"]: g for g in [*main, *anchors]}


def pressure(rows, runner=run_tests, workers=4):
    extra = load(HERE / "extension" / "cases.json")

    def one(row):
        tested = row["op"] == "submit"
        cases = extra[row["task"]]
        result = runner(row["files"], cases) if tested else {}
        check(not tested or set(result) == set(cases), "missing extra checks")
        return dict(
            id=row["id"],
            task=row["task"],
            input=digest(row),
            suite=digest(cases),
            count=len(result),
            errors=failures(result),
        )

    if workers == 1:
        return list(map(one, rows))
    with ThreadPoolExecutor(workers) as pool:
        return list(pool.map(one, rows))


def shadow_input(records):
    rows = []
    for g in records["records"]:
        if not g["shared"]:
            continue
        for r in g["rows"]:
            rows.append(
                dict(
                    id=r["id"],
                    task=None,
                    op=r["op"],
                    files=r["files"],
                    shared=g["shared"]["events"],
                    later=[e for e in r["events"] if e["kind"] == "read"],
                )
            )
    return sorted(rows, key=lambda r: r["id"])


def supplement(create=False, v8=False):
    from .shadow import audit

    _, records, blind, grades = verified()
    tests = [r for r in blind if r["task"].startswith("a")]
    cards = shadow_input(records)
    for r in cards:
        r["task"] = grades[r["id"]]["task"]
    check(len(cards) == 72 and len(tests) == 96, "extra rows")
    if v8:
        from .judge.preflight import engine

        with engine(True) as (runner, stats):
            data = pressure(tests, runner, workers=1)
            publish(EXT, data, False)
            print("cross-engine additional", stats)
        return
    publish(LIVE / "shadow-input.json", cards, create)
    extra = pressure(tests)
    publish(EXT, extra, create)
    with ThreadPoolExecutor(4) as pool:
        # Independent VMs. Keep per-row measurement order and verify the global anonymous set.
        check(len({r["id"] for r in cards}) == len(cards), "shadow ids")
        parts = list(pool.map(audit, [cards[i : i + 6] for i in range(0, len(cards), 6)]))
    audits = [r for part in parts for r in part]
    for r, a in zip(cards, audits, strict=True):
        check(a["id"] == r["id"] and a["binding"] == digest(r), "shadow binding")
    publish(SHADOW, audits, create)
    print("supplementary rows", len(extra), len(audits), "run", sum(r["count"] for r in extra))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("primary", "supplement"))
    parser.add_argument("--create", action="store_true")
    parser.add_argument("--v8", action="store_true")
    args = parser.parse_args()
    if args.v8 and (args.create or args.action != "supplement"):
        parser.error("V8 verifies existing supplementary grades only")
    if args.action == "primary":
        primary(args.create)
    else:
        supplement(args.create, args.v8)
