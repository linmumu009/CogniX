"""Build the visible calls from the legacy package, separately from grading."""

from concurrent.futures import ThreadPoolExecutor
from checks.engineering.ledger import check
from checks.green_review.compatibility import publish_or_check
from premise_agent.bench import batch, legal_result
from .tasks import PORTS, build, VISIBLE


def visible(k, engine=None):
    t = PORTS[k]
    result = batch(build(t.package, t.legacy), t.inputs, engine, "examples")
    check(all(legal_result(r) for r in result), "reference failed " + k + " " + str(result)[:180])
    examples = [{"input": p, **r["value"]} for p, r in zip(t.inputs, result, strict=True)]
    t.ticket(examples)
    return examples


def collect(engine=None):
    if engine:
        return {k: visible(k, engine) for k in PORTS}
    with ThreadPoolExecutor(4) as pool:
        return dict(zip(PORTS, pool.map(visible, PORTS), strict=True))


if __name__ == "__main__":
    import argparse

    p = argparse.ArgumentParser()
    p.add_argument("--create", action="store_true")
    publish_or_check(VISIBLE, collect(), p.parse_args().create)
