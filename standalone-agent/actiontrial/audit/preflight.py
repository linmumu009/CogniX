"""Read-only calibration and initial, repaired, broken and ambiguous-choice controls."""
from argparse import ArgumentParser

from discovery.record import encode
from engineering.runner import run_tests
from fieldtrial.judge import check
from fieldtrial.judge.preflight import engine, preflight as controls
from . import bank


def preflight(runner=run_tests):
    def confirmed(files, tests):
        outcomes = runner(files, tests)
        check(set(outcomes.values()) <= {"pass", "exception", "mismatch"}, "inconclusive control")
        return outcomes

    report = controls(bank(), confirmed)
    check([report["tasks"][k]["profile"] for k in ("h4", "h5", "h6")] == ["keep", "repair", "ask"],
          "historical control drift")
    return report


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--v8", action="store_true", help="compare every check in isolated V8 workers")
    args = parser.parse_args()
    with engine(args.v8) as (runner, stats):
        report = preflight(runner)
    items = report["tasks"].values()
    print(encode(dict(stats, bank=report["bank"], profiles=report["profiles"], tasks=len(items),
                      public=sum(t["public"] for t in items), hidden=sum(t["hidden"] for t in items))))


if __name__ == "__main__":
    main()
