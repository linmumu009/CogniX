"""Full recovery from the Git archive, without any private ledger, API or desktop profile."""
import argparse
from discovery.record import digest, load
from .analysis import build, comparisons
from .campaign import verify
from .confirm import confirm
from .design import HERE, BATCH, check
from .extra import cross
from .preflight import boundaries
from .review import review
from .sensitivity import posthoc
from .viewer import render
from . import points, tables
from fieldtrial.judge.preflight import engine


def same(name, value):
    check(digest(value) == digest(load(BATCH / (name + ".json"))), "different " + name)
    print(name, digest(value), flush=True)


def replay(v8=False):
    controls = boundaries()
    print("independent arguments", controls["n"], flush=True)
    rows = verify()
    extended, engines = cross(rows, compare=v8)
    same("extended", extended)
    old = load(BATCH / "engines.json")
    for k in ("grades", "additional"):
        check(old[k] == engines[k], "wrong auxiliary artifact")
    if v8:
        for step in ("main", "total"):
            for k in ("compared", "reason_differences"):
                check(old[step][k] == engines[step][k], "different engine checks")
        print("cross-engine", engines["total"], flush=True)
    data = build()
    same("analysis", data)
    confirm(data)
    reviewed = review(data["rows"])
    same("review", reviewed)
    with engine(v8) as (runner, stats):
        observed = points.ledger(reviewed["observations"], runner)
    points.verify(observed)
    same("points", observed)
    if v8:
        check(
            stats["compared"] == sum(map(len, observed.values()))
            and not stats["reason_differences"],
            "point comparison drift",
        )
        print("additional cross-engine checks", stats)
    sensitivity = posthoc()
    same("sensitivity", sensitivity)
    check(render(data) == (HERE / "RESULTS.html").read_text("utf8"), "report drift")
    panels = comparisons(data["rows"])
    tables.verify(data, panels, sensitivity)
    for p, panel in panels.items():
        print(
            p,
            "paths / qualified deliveries / correct questions / wrong / held",
            {
                k: tuple(v[x] for x in ("n", "good", "ask", "wrong", "held"))
                for k, v in panel["all"]["arms"].items()
            },
        )
    print(
        "offline replay OK", len(rows), "paths", data["physical"]["all"]["requests"], "registered"
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--v8", action="store_true", help="also run locally sandboxed Chrome workers"
    )
    replay(parser.parse_args().v8)
