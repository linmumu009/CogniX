"""Offline evidence loop. A reproducible discrepancy can withhold, never approve, a release."""
from dataclasses import dataclass
from time import perf_counter_ns
from discovery.record import digest, encode
from .domain import Domain, check
from .explore import Explorer

LIMIT = 6
ARMS = "RULBA"
SEED = 27010204


def micros(t):
    return max(0, (perf_counter_ns() - t) // 1000)


def reading(raw):
    """Preserve JSON distinctions. A missing reading does not prove agreement or disagreement."""
    check(len(raw) == 4, "incomplete cell")
    if not all(set(item) == {"value"} for item in raw):
        return "unknown"
    candidate, source, again, second = map(encode, raw)
    if candidate != second or source != again:
        return "unknown"
    return "same" if candidate == source else "conflict"


def decision(prefix, cells=(), exhausted=False):
    states = {q["state"] for seq in (prefix, cells) for q in seq}
    if "conflict" in states:
        return "block"
    if exhausted or "unknown" in states:
        return "unknown"
    return "open"


@dataclass(frozen=True)
class Grant:
    """The caller, not the measured program, supplies these versioned rights."""

    owner: str | None
    contract: str
    binding: tuple
    current: bool = True
    authoritative: bool = True
    disputed: bool = False

    def status(self, actual):
        if not self.owner:
            return "clarify"
        if not self.current or self.binding != tuple(actual):
            return "rebind"
        if self.disputed or not self.authoritative:
            return "investigate"
        return "ready"


def feedback(cell):
    # The selector never receives the test verdict, program, candidate output or cost.
    return cell["read"][1] if cell["state"] != "unknown" else {}


class Invalidated(ValueError):
    pass


class Agent:
    def __init__(self, schema, public, prior, grant, engine):
        self.schema = schema
        self.public = list(public)
        self.prior = list(prior)
        self.domain = Domain(schema)
        self.grant = grant
        self.engine = engine
        self.version = grant
        self.prefix = None
        self.seed = digest([SEED, schema, public, prior])
        check(
            len({self.domain.rank(x) for x in [*public, *prior]}) == len(public) + len(prior),
            "duplicate warm-up",
        )

    def status(self):
        s = self.grant.status(self.engine.bindings)
        if s == "ready" and self.grant != self.version:
            return "rebind"
        return s

    def assert_fresh(self):
        if self.status() != "ready":
            raise Invalidated("snapshot or scope changed")

    def measure(self, x, why, parents, start, selection=0):
        self.assert_fresh()
        self.domain.rank(x)
        before = encode(x)
        batch = self.engine.compare(x)
        self.assert_fresh()
        check(encode(x) == before, "mutated input")
        raw = [p[0] for p in batch]
        return dict(
            x=x,
            read=raw,
            us=[p[1] for p in batch],
            state=reading(raw),
            why=why,
            parents=list(parents),
            wall=micros(start),
            selection=selection,
        )

    def begin(self):
        self.assert_fresh()
        check(self.prefix is None, "already measured")
        self.prefix = [
            self.measure(x, label, [], perf_counter_ns())
            for seq, label in [(self.public, "public"), (self.prior, "prior")]
            for x in seq
        ]

    def trial(self, arm, rep):
        self.assert_fresh()
        check(
            self.prefix is not None and type(rep) is int and rep >= 1, "missing experiment prefix"
        )
        start = perf_counter_ns()
        e = Explorer(self.schema, self.public, self.prior, arm, self.seed + "/" + str(rep))
        e.warm([feedback(c) for c in self.prefix])
        prep = micros(start)
        cells = []
        for _ in range(LIMIT):
            start = perf_counter_ns()
            q = e.ask()
            if q is None:
                break
            picked = micros(start)
            c = self.measure(q.x, q.why, q.parents, start, picked)
            update = perf_counter_ns()
            e.observe(q, feedback(c))
            c["selection"] += micros(update)
            c["wall"] = micros(start)
            cells.append(c)
        self.assert_fresh()
        exhausted = len(cells) < LIMIT
        return dict(
            arm=arm,
            round=rep,
            cells=cells,
            prep=prep,
            exhausted=exhausted,
            decision=decision(self.prefix, cells, exhausted),
        )

    def check_draft(self, arm="L", rep=1):
        """A single deployable path; compare complete trial arms only in the evaluator."""
        if self.status() != "ready":
            return dict(decision=self.status(), prefix=[], cells=[])
        try:
            if self.prefix is None:
                self.begin()
            path = self.trial(arm, rep)
        except Invalidated:
            return dict(decision="rebind", prefix=[], cells=[])
        return dict(
            **path,
            prefix=self.prefix,
            contract=self.version.contract,
            binding=self.version.binding,
            owner=self.version.owner
        )
