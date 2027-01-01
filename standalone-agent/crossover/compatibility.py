"""Post-unblinding replication with Node-style relative .js fallback, including the extra tests."""
from argparse import ArgumentParser
from concurrent.futures import ThreadPoolExecutor

from discovery.record import digest, load, save
from .__main__ import BATCH, locked, reconstruct
from .judge import bank, check
from .judge.portability import evaluate
from .supplement import extended


def rerun():
    anon, _ = reconstruct(locked(), load(BATCH/"records.json"))
    public, private = bank()
    _, extra = extended()
    previously = load(BATCH/"portability.json")

    def repeat(pair):
        a, p = pair
        files, k = a["files"], a["task"]
        check(p["id"] == a["id"], "anonymous order")
        if a["op"] != "submit":
            return None
        check(p["version"] == digest(files) and p["original_error"] not in ("syntax","files"),
              "unexpected input")
        visible = public[k]["examples"]
        tests = visible + private[k]["tests"]
        extra_tests = extra[k]["tests"] if k in extra else []
        all_tests = tests + extra_tests
        _, errors = evaluate(files, all_tests, len(visible), True)
        baseline = [i for i,x in enumerate(errors[:len(tests)]) if x]
        prior = p["compatible"]
        check(baseline == prior["public_failed"] + [len(visible)+i for i in prior["hidden_failed"]],
              "compatibility replay mismatch")
        return dict(id=a["id"], version=p["version"], bank=digest(all_tests),
                    original=p["original"]["ok"], compatible=not baseline, combined=not any(errors),
                    extra_failed=[i for i,x in enumerate(errors[len(tests):]) if x],
                    test_count=len(all_tests))

    with ThreadPoolExecutor(4) as pool:
        return [g for g in pool.map(repeat, zip(anon, previously, strict=True)) if g]


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--save", action="store_true")
    args = parser.parse_args()
    rows = rerun()
    path = BATCH/"compatible-extra.json"
    if args.save:
        save(path, rows)
    else:
        check(load(path) == rows, "compatibility evidence changed")
    print(len(rows), sum(g["test_count"] for g in rows), sum(g["combined"] for g in rows))


if __name__ == "__main__":
    main()
