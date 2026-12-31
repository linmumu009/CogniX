"""Optional independent authorized sources. Repeat readings within one source never add authority."""
from __future__ import annotations
from dataclasses import dataclass
from typing import Callable
from .decision import Reply


@dataclass(frozen=True)
class Source:
    issuer: str
    run: Callable[[str, str], Reply]


class Confirm:
    """If at most one distinct source can be wrong, a second agreement suffices.

    Distinct authorized issuers and the one-fault bound are deployment assumptions,
    not properties that can be inferred from the content of a reply.
    """

    def __init__(self, sources: tuple[Source, ...], units: int):
        ids = {s.issuer for s in sources}
        if not 2 <= len(sources) <= 3 or len(ids) != len(sources) or not all(ids):
            raise ValueError("independent issuers required")
        if type(units) != int or units < 0:
            raise ValueError("invalid evidence budget")
        self.sources = sources
        self.left = units
        self.log = []

    def __call__(self, binding, name):
        outcomes = []
        for src in self.sources:
            if not self.left:
                break
            self.left -= 1
            answer = src.run(binding, name).result(binding, name)
            self.log.append((src.issuer, name, answer))
            if answer is not None and answer in outcomes:
                return Reply(binding, name, answer, answer, True, False)
            outcomes.append(answer)
        return Reply(binding, name, None, None, False, False)
