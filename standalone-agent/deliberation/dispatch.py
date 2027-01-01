"""Start only isolated, read-only forecasts early. Settle in declaration order."""
from __future__ import annotations
from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from typing import Callable, Iterable


@dataclass(frozen=True)
class Request:
    version: str
    scope: str
    op: str = "forecast"


def ordered(
    requests: Iterable[Request],
    scope: Callable[[], str],
    read: Callable,
    *,
    parallel=True,
    limit=12,
):
    """Stream local declarations, share identical work and refuse stale results.

    This is deliberately not a generic tool executor. The only installed
    capability is the sandboxed forecast supplied by the host.
    """
    pinned = scope()
    slots: dict[Request, Future] = {}
    with ThreadPoolExecutor(max_workers=2 if parallel else 1) as pool:
        for i, item in enumerate(requests):
            if i >= limit or item.op != "forecast" or scope() != pinned or item.scope != pinned:
                raise ValueError("forecast outside authorized batch")
            if item not in slots:
                slots[item] = pool.submit(read, item.version)
                if not parallel:
                    slots[item].result()
        settled = [f.result() for f in slots.values()]
        if scope() != pinned or any(
            r.version != v.version for r, v in zip(slots, settled, strict=True)
        ):
            raise ValueError("stale or mispaired prediction")
        return settled
