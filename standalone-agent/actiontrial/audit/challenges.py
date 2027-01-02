"""Frozen public-input probes. Only this file's public rules and fixture are read."""
from pathlib import Path

from discovery.record import digest, encode, load
from . import ROOT

FIXTURE = "41b82f44f66d4b4dd51032ab2d793b70d87035aba255ed207b68ea82d1b7a7fc"
RULES = "1fd2303e5c1f1d3992af2d899891839e0ebb0908be63feb884789c35b44b6aee"


def rules():
    current = load(ROOT / "inquiry/public.json")
    previous = load(ROOT.parent / "fieldtrial/investigation/public.json")
    inputs = {k: v["input"] for k, v in current.items()}
    inputs.update({f"h{i}": previous[f"b{i}"]["input"] for i in (4, 5, 6)})
    schema = load(ROOT / "inquiry/schema.json")
    return dict(inputs=inputs, schema=schema)


def cases():
    if digest(rules()) != RULES:
        raise ValueError("public input rules changed")
    rows = load(Path(__file__).with_name("challenges.json"))
    if digest(rows) != FIXTURE:
        raise ValueError("challenge fixture changed")
    return rows


def compare(decide):
    """decide(task, input) must return a bool. No labels are passed to it."""
    rows = cases()
    accepted, rejected, unresolved = [], [], []
    for row in rows:
        try:
            actual = decide(row["task"], row["input"])
        except Exception:
            actual = None
        if type(actual) is not bool:
            unresolved.append(row["id"])
        elif actual != row["valid"]:
            (accepted if actual else rejected).append(row["id"])
    return dict(n=len(rows), valid=sum(row["valid"] for row in rows), fixture=FIXTURE,
                false_accept=accepted, false_reject=rejected, unresolved=unresolved)


if __name__ == "__main__":
    items = cases()
    print(encode(dict(n=len(items), valid=sum(r["valid"] for r in items),
                      fixture=FIXTURE, rules=RULES)))
