"""Rebuild this experiment with no transport, secrets or private ledger."""
import argparse
from discovery.record import digest, load
from . import analysis, audit, challenge, confirm, outcomes, viewer
from .campaign import verify, retain
from .design import BATCH, HERE, check
from .preflight import history_check, boundaries
from .design import bank


def match(name, data, create):
    path = BATCH / (name + ".json")
    if create:
        retain(path, data)
    check(digest(load(path)) == digest(data), "different result " + name)
    print(name, digest(data), flush=True)


def replay(*, v8=False, build=False):
    bundle = confirm.inputs()
    seal, _, archive, expected = bundle
    if not build:
        # The first publication already requires verify(export=True) before the blind score lock.
        blind = verify()
        scores, stats = audit.grade(blind)
        check(scores == expected, "anonymous scores changed")
        print("anonymous submissions", stats["submissions"], flush=True)
    cases = bank()
    print(
        "verified historical observations",
        history_check(cases),
        "boundary cases",
        boundaries(cases),
        flush=True,
    )
    independent = confirm.audit_account(bundle)
    match("recount", independent, build)
    measurements = confirm.retest(bundle)
    match("points", measurements, build)
    additional = confirm.additional(bundle, measurements)
    match("additional", additional, build)
    data = analysis.derive(bundle, measurements, additional)
    match("analysis", data, build)
    summary = analysis.panels(data)
    analysis.confirm(data, independent, summary)
    if build and not (BATCH / "timings.json").exists():
        retain(BATCH / "timings.json", challenge.times(bundle))
    print("timed batches", challenge.verify_times(bundle, load(BATCH / "timings.json")), flush=True)
    inventory = challenge.inventory()
    extra = challenge.pressure(bundle, inventory)
    match("unseen", extra, build)
    outcomes.export(data, summary, create=build)
    viewer.verify(create=build)
    if not build:
        from .publication import publication

        publication(data, summary)
    if v8:
        other = confirm.crosscheck(bundle, measurements)
        if build:
            retain(BATCH / "engines.json", other)
        saved = load(BATCH / "engines.json")
        check(dict(other, browser=saved["browser"]) == saved, "different cross-engine observation")
        print(
            "cross-engine",
            sum(other["counts"].values()),
            "decisions differ",
            other["verdict_changes"],
            flush=True,
        )
        if not build:
            from .portability import verify as verify_pressure

            verify_pressure(bundle, inventory)
    print(
        "offline verified",
        len(data["rows"]),
        "endpoints",
        archive["charged"],
        "requests",
        flush=True,
    )
    return data, summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--v8", action="store_true")
    parser.add_argument(
        "--freeze-analysis",
        action="store_true",
        help="Initial analysis only. Never replaces an existing result.",
    )
    args = parser.parse_args()
    replay(v8=args.v8, build=args.freeze_analysis)
