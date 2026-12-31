"""When should an agent pay for an idea? Compare identical post-repair tests."""

from discovery.record import encode
from premise_agent.search import Search


def next_batch(job, code, first_three):
    """Only the first three inputs and their outcomes are available at this decision."""
    search = Search(job, job.legacy, code)
    proposed = search.choose("local", 6)
    if (
        encode([p["input"] for p in proposed[:3]]) != encode([x["input"] for x in first_three])
        or len(first_three) != 3
        or any(r["state"] != "same" for r in first_three)
    ):
        raise ValueError("not an unresolved first batch")

    def associations(rows):
        return {tuple(a) for r in rows for a in r["split"] if a[0] in ("equal", "paired")}

    remaining = sorted(associations(proposed[3:]) - associations(proposed[:3]))
    return {"mode": "local" if remaining else "joint", "unexamined": remaining}


def gate(job, code, review):
    local = review["local"]
    joint = review["joint"]
    first = local["measurements"][:3]
    if encode(first) != encode(joint["measurements"][:3]):
        raise ValueError("incompatible first batch")
    if any(r["state"] == "unknown" for r in first):
        return {"mode": "joint", "unexamined": None}
    if any(r["state"] == "different" for r in first):
        if not local["proof"] or local["proof"] != joint["proof"]:
            raise ValueError("cannot rely on an unconfirmed measurement")
        return {"mode": "local", "unexamined": None}
    return next_batch(job, code, first)
