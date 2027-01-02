"""Hit every slot with a fake transport in a disposable directory. Cannot contact a model."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from crossover.ledger import Ledger
from discovery.record import digest, encode
from .campaign import material, signature, reconcile
from .contract import CAP, MODELS, check
from .engine import play, anonymous, replay
from .judge import validate_rows, bank


def fake(model, route, q):
    check(route == "fixture", "mock only")
    query = dict(
        input='{"value":42,"bytes":42,"args":["a"]}',
        source="candidate",
        expect="42",
        ifSame="keep",
        ifDifferent="change",
    )
    if q["name"] == "investigate":
        data = dict(
            provisional="keep",
            queries=[query, dict(query, input='{"value":0,"bytes":0,"args":[]}')],
        )
    elif q["name"] == "prepare":
        data = dict(note="draft")
    elif "queries" in q["schema"]["properties"]:
        data = dict(action="probe", queries=[query], content="")
    else:
        data = dict(action="keep", content="")
    return dict(
        reported=model,
        data=data,
        input=180,
        output=80,
        tokens=260,
        reasoning=20,
        cached=0,
        wire="tool",
        ms=10,
    )


def rehearse():
    s = signature()
    public, tools = material()
    routes = dict.fromkeys(MODELS, "fixture")
    with TemporaryDirectory(prefix="field-test-") as tmp:
        ledger = Ledger(Path(tmp), digest(s), routes, CAP, fake)

        def one(g):
            def ask(uid, turn, q):
                return ledger.ask(dict(id=uid, model=g["model"]), turn, q)

            params = (g, public[g["task"]], tools.get(g["task"], {}))
            result = play(*params, ask)
            return replay(*params, result)

        with ThreadPoolExecutor(4) as pool:
            records = list(pool.map(one, s["groups"]))
        check(ledger.count == CAP, "failed to exercise the maximum")
        archive = dict(seal=digest(s), charged=CAP, records=records)
        resumed = Ledger(Path(tmp), digest(s), routes, CAP, fake)
        reconcile(s, resumed, archive)
        rows = anonymous(s["groups"], records)
        validate_rows([r for r in rows if not r["task"].startswith("k")], bank())
        print(
            encode(
                dict(transport="mock", physical=resumed.count, paths=len(rows), blind=digest(rows))
            )
        )


if __name__ == "__main__":
    rehearse()
