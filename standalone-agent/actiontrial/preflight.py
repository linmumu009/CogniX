"""Exercise every potential paid slot using a synthetic local transport only."""
from pathlib import Path
from tempfile import TemporaryDirectory

from crossover.ledger import Ledger
from discovery.record import load
from .audit.challenges import compare
from .campaign import execution
from .design import CAP, MODELS, bank, check, schedule
from .wire import problem


def boundaries():
    result = compare(lambda task, x: problem(task, x) is None)
    check(
        not any(result[k] for k in ("false_accept", "false_reject", "unresolved")),
        "input validator drift",
    )
    return result


def simulated(m, route, q):
    """Deliberately exercise an invalid scalar opening, a further probe and failed public checks."""
    check(route == "offline", "unexpected route")
    if q["name"] == "investigate":
        data = dict(inputs=["true"])
    elif "inputs" in q["schema"]["properties"]:
        data = dict(action="probe", content="", inputs=["false"])
    else:
        data = dict(action="keep", content="")
    e = q["effort"]
    return dict(
        data=data,
        input=40,
        output=160,
        tokens=200,
        cached=0,
        ms=1,
        echo="high" if e == "default" else e,
        reported=m,
        items=int(e != "none"),
        reasoning={"default": 125, "none": 0, "low": 25}[e],
    )


def full():
    groups = schedule()
    cases = bank()
    with TemporaryDirectory(prefix="act-offline-") as d:
        root = Path(d)
        folder = root / "groups"
        folder.mkdir()
        book = Ledger(root, "offline", {m: "offline" for m in MODELS}, CAP, transport=simulated)
        trial = execution(book, groups, cases, folder, checkpoints=False)
        check(book.count == CAP and len(trial) == len(groups), "not all positions exercised")
        check(
            all(
                r["op"] == "hold"
                for g in trial
                for r in g["rows"]
                if r["arm"] in ("DR", "DF", "LF", "LR")
            ),
            "initial defect passed public checks",
        )

        def no_transport(*args):
            raise AssertionError("repeated physical call")

        reopened = Ledger(root, "offline", book.routes, CAP, transport=no_transport)
        for g, c in zip(groups, trial, strict=True):
            for call in c["calls"]:
                check(call["reply"]["reported"] == g["model"], "wrong identity")
        # Restart one interrupted group with paid replies but no completed group file.
        from .run import Group, settings

        gate = settings(groups[:16], trial[:16])
        for panel in ("a", "b", "h"):
            g = next(g for g in groups if g["task"].startswith(panel))

            def ask(uid, n, q):
                return reopened.ask(dict(id=uid, model=g["model"]), n, q)

            restored = Group(g, cases[g["opening"] or g["task"]], gate, ask).run()
            check(
                restored["calls"] == load(folder / (g["id"] + ".json"))["calls"], "changed restart"
            )
        return dict(
            calls=book.count,
            groups=len(groups),
            paths=sum(len(g["rows"]) for g in trial),
            checks=boundaries(),
            restored=3,
        )


if __name__ == "__main__":
    print(full())
