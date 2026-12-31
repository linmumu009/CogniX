"""Verify public examples and pin complete reference digests before collecting any drafts."""

from concurrent.futures import ThreadPoolExecutor

from checks.engineering.ledger import check
from checks.green_review.compatibility import publish_or_check
from checks.premises.tasks import build
from discovery.record import digest, encode
from premise_agent.bench import batch, legal_result
from .catalog import PORTS, VISIBLE, REFERENCE, domain


def collect(key, engine=None):
    t = PORTS[key]
    if engine:
        engine.key = key
    points = domain(t.spec)
    results = batch(build(t.package, t.legacy), points, engine, "grid.reference")
    check(all(map(legal_result, results)), "bad reference " + key + str(results[:1])[:120])
    by = {encode(x): r["value"]["output"] for x, r in zip(points, results, strict=True)}
    visible = [{"input": x, "output": by[encode(x)]} for x in t.inputs]
    t.ticket(visible)
    return visible, {
        "size": len(points),
        "order": digest(points),
        "results": digest(results),
        "producer": t.authority,
        "outputs": len(set(map(encode, by.values()))),
    }


def run(create=False, engine=None):
    if engine:
        rows = {k: collect(k, engine) for k in PORTS}
    else:
        with ThreadPoolExecutor(4) as pool:
            rows = dict(zip(PORTS, pool.map(collect, PORTS), strict=True))
    brief = {k: q for k, (_, q) in rows.items()}
    publish_or_check(VISIBLE, {k: v for k, (v, _) in rows.items()}, create)
    publish_or_check(REFERENCE, brief, create)
    print(
        "grid", sum(q["size"] for q in brief.values()), {k: q["outputs"] for k, q in brief.items()}
    )
