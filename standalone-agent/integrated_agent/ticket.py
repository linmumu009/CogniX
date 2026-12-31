"""Inputs available to a maintainer. No solution, grading function or future revision."""
from __future__ import annotations
from dataclasses import dataclass, asdict
import re
from discovery.record import digest, encode
from premise_agent.domain import Job, accepts
from .runtime import probe


@dataclass(frozen=True)
class Surface:
    api: str  # pure adapter using load("relative/module.js")
    spec: dict
    stable: list[dict]  # disjunction of public, sufficient conditions for legacy output equality
    promises: dict  # unconditional named predicates on observations, licensed by the request

    @property
    def entries(self):
        return sorted(set(re.findall(r"""load\(['"]([^'"]+)['"]\)""", self.api)))

    def programs(self, points):
        return [probe(self.api, x) for x in points]

    def compatible(self, x):
        return any(
            all(encode(x[k]) in {encode(v) for v in choices} for k, choices in row.items())
            for row in self.stable
        )

    def binding(self):
        return digest(asdict(self))


@dataclass(frozen=True)
class Ticket:
    text: str
    surface: Surface
    examples: list[dict]
    legacy: list[dict]
    update: int = 0

    def __post_init__(self):
        keys = [encode(v["input"]) for v in self.tests]
        if (
            len(keys) > 24
            or not self.examples
            or len(self.legacy) < 2
            or len(keys) != len(set(keys))
            or any(
                not self.surface.compatible(r["input"])
                or not accepts(self.surface.spec, r["input"])
                for r in self.legacy
            )
        ):
            raise ValueError("invalid public obligation")

    @property
    def tests(self):
        return self.examples + self.legacy

    def binding(self):
        return digest(asdict(self))

    def job(self):
        return Job(self.text, self.surface.spec, self.legacy, self.surface.api, self.binding())

    def describe(self):
        lines = [
            self.text,
            "Visible checks (input -> expected result, $undefined and $NaN are sentinels)",
        ]
        lines.extend(encode(r["input"]) + " -> " + encode(r["output"]) for r in self.tests)
        if self.surface.promises:
            lines.append(
                "Additional required properties on supported inputs "
                + encode(self.surface.promises)
            )
        return "\n".join(lines)
