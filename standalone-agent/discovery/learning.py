"""Propose features when a cheap description fails. Earn the right to predict by a fresh audit."""

from __future__ import annotations

from collections import Counter
from copy import deepcopy
from itertools import product
from typing import Iterable

from decision_agent.model import fields, integer, name
from inquiry.records import check

from .abstraction import abstract, challenge
from .features import (
    Data,
    Expr,
    Rule,
    Samples,
    collision,
    export,
    fit,
    load_expr,
    local,
    size,
    variants,
    window,
)
from .record import digest, packet, reply


def flip(x: str, i: int) -> str:
    return x[:i] + str(1 - int(x[i])) + x[i + 1 :]


def contrast(samples: Samples, anchor: str) -> tuple[str, list[str]]:
    """Hold the other bits fixed, then cross the positions that actually changed a verdict."""
    neighbors = [flip(anchor, i) for i in range(len(anchor))]
    missing = [x for x in neighbors if x not in samples]
    if missing:
        return "localize", missing
    changed = [i for i, x in enumerate(neighbors) if samples[x] != samples[anchor]]
    if 1 <= len(changed) <= 3:
        words = []
        for bits in product("01", repeat=len(changed)):
            row = list(anchor)
            for i, v in zip(changed, bits):
                row[i] = v
            x = "".join(row)
            if x not in samples:
                words.append(x)
        return "combine", words
    return "outside", []


def design(n: int, rule: Rule) -> list[str]:
    if n <= 7:
        return [format(i, f"0{n}b") for i in range(1 << n)]
    # Cover all counts in both directions. For larger fixed-coordinate
    # representations also cross the selected coordinates in opposite contexts.
    words = [x for k in range(n + 1) for x in ("0" * (n - k) + "1" * k, "1" * k + "0" * (n - k))]
    positions = [p - 1 if p > 0 else n + p for p in rule.features if isinstance(p, int)]
    for background in "01":
        for values in product("01", repeat=len(positions)):
            xs = [background] * n
            for j, v in zip(positions, values):
                xs[j] = v
            words.append("".join(xs))
    covered = {rule.code(x) for x in words}
    if len(covered) < len(rule.table) and n <= 12:
        for i in range(1 << n):
            x = format(i, f"0{n}b")
            cell = rule.code(x)
            if cell not in covered:
                words.append(x)
                covered.add(cell)
                if len(covered) == len(rule.table):
                    break
    return list(dict.fromkeys(words))


def offer_pool(n: int, library: tuple[Expr, ...], roots: tuple[Expr, ...]) -> tuple[Expr, ...]:
    base = local(n)
    extra = set()
    for root in roots + library:
        extra.update(variants(root))
    # Preserve independent sources before elaborations. A large reply cannot
    # force unbounded combinatorial search.
    return tuple(
        dict.fromkeys(
            (
                *base,
                *library,
                *roots,
                *abstract(roots + library),
                *sorted(extra, key=lambda e: (size(e), repr(e))),
            )
        )
    )[:68]


class Laboratory:
    """The caller supplies only the requested rows or a model receipt, never a fitted rule."""

    def __init__(
        self, task: Data, *, library: tuple[Expr, ...] = (), receipts: Iterable[Data] = ()
    ):
        fields(
            task, "learning", "scope criterion observations widths budget calls price opportunity"
        )
        self.scope = name(task["scope"], "scope")
        self.criterion = name(task["criterion"], "criterion")
        rows = deepcopy(packet(task["observations"]))
        self._samples: Samples = {x: y for x, y in rows}
        check(all(1 <= len(x) <= 16 for x in self._samples), "learning width outside 1..16")
        w = task["widths"]
        check(
            isinstance(w, list)
            and len(w) <= 16
            and all(type(i) is int and 1 <= i <= 16 for i in w)
            and len(w) == len(set(w)),
            "invalid laboratory authorization",
        )
        self.widths = tuple(sorted(w))
        self.limit = integer(task["budget"], "budget")
        self.calls = integer(task["calls"], "calls")
        check(self.calls <= 2, "at most two calls per problem")
        self.price = integer(task["price"], "price", 1)
        self.opportunity = integer(task["opportunity"], "opportunity")
        check(len(library) <= 12, "too many prior features")
        self.library = tuple(load_expr(export(e)) for e in library)
        self._chain = digest(["discover-v1", task, self.library])
        self._receipts: list[Data] = []
        self._history: list[Data] = []
        self._pending: Data | None = None
        self._candidate: Rule | None = None
        self._verified: Rule | None = None
        self._roots: tuple[Expr, ...] = ()
        self._asked: set[str] = set()
        self._issued = 0
        self._spent = 0
        self._error: str | None = None
        self._original = collision(self._samples)
        self._rejected = 0
        self._first_size = len(self._samples)
        counter = Counter(self._samples.values())
        self._anchor = None
        if (
            len(counter) == 2
            and len({len(x) for x in self._samples}) == 1
            and len(rows[0][0]) in self.widths
        ):
            self._anchor = min(self._samples, key=lambda x: (counter[self._samples[x]], x))
        for receipt in receipts:
            self.receive(receipt)

    @property
    def rule(self) -> Rule | None:
        return self._verified

    def _can(self, cost: int) -> str | None:
        if self._spent + cost > self.limit:
            return "budget"
        if self._spent + cost >= self.opportunity:
            return "low_value"
        return None

    def _request(self, words: list[str], purpose: str, rule: Rule | None = None) -> Data:
        cost = len(words)
        reason = self._can(cost)
        if reason:
            return {"status": "stopped", "reason": reason, "next_cost": cost}
        action: Data = {"status": "observe", "purpose": purpose, "inputs": words, "cost": cost}
        if rule:
            action["forecast"] = [rule.predict(x) for x in words]
            action["candidate"] = rule.describe()
        return action

    def _decide(self) -> Data:
        if self.rule:
            return {"status": "tested", "rule": self.rule.describe()}
        if self._error:
            return {"status": "stopped", "reason": self._error}
        if len(set(self._samples.values())) == 1:
            return {"status": "stopped", "reason": "one_outcome"}
        if self._anchor:
            kind, xs = contrast(self._samples, self._anchor)
            if xs:
                return self._request(xs, kind)
        seen = {len(x) for x in self._samples}
        fresh = [n for n in self.widths if n > max(seen)]
        if len(fresh) < max(1, 3 - len(seen)):
            return {"status": "stopped", "reason": "no_independent_width"}
        n = min(seen)
        pool = offer_pool(n, self.library, self._roots)
        self._candidate = fit(self._samples, pool)
        c = self._candidate
        if c:
            for new in fresh:
                words = design(new, c)
                if {c.code(x) for x in words} == set(range(len(c.table))):
                    rival = None
                    if len(seen) >= 2 and (self._roots or self.library):
                        moving = any(map(window, c.features))
                        pool2 = tuple(e for e in pool if bool(window(e)) != moving)
                        rival = fit(self._samples, pool2)
                    split = challenge(c, rival, words, fresh)
                    if split and not split["authorized"]:
                        return {
                            "status": "stopped",
                            "reason": "unlicensed_distinction",
                            "challenge": split,
                        }
                    if split and split["input"] not in words:
                        words.append(split["input"])
                    action = self._request(words, "validate" if len(seen) >= 2 else "extend", c)
                    if split:
                        action["challenge"] = split
                    return action
            return {"status": "stopped", "reason": "missing_cells"}
        if self._issued >= self.calls:
            return {"status": "stopped", "reason": "outside_search"}
        # Supplying a hypothesis has no value if even the least costly
        # independent review could not be funded afterwards.
        minimum = self.price + sum(
            (1 << v) if v <= 7 else 2 * v for v in fresh[: max(1, 3 - len(seen))]
        )
        reason = self._can(minimum)
        if reason:
            return {"status": "stopped", "reason": reason, "next_cost": minimum}
        rows = [[x, y] for x, y in self._samples.items()]
        if len(rows) > 160:
            rows = rows[:64] + rows[-96:]
        if digest(rows) in self._asked:
            return {"status": "stopped", "reason": "no_new_evidence"}
        return {
            "status": "propose",
            "rows": rows,
            "cost": self.price,
            "gap": collision(self._samples),
            "minimum_with_review": minimum,
        }

    def decide(self) -> Data:
        if self._pending is None:
            action = self._decide()
            action.update(spent=self._spent, remaining=self.limit - self._spent, calls=self._issued)
            if action["status"] in ("observe", "propose"):
                action["ticket"] = digest([self._chain, action])
            self._pending = action
        return deepcopy(self._pending)

    def receive(self, receipt: Data) -> None:
        state = self.decide()
        ask = state["status"]
        check(ask in ("observe", "propose"), "no pending study action")
        fields(receipt, "study receipt", "ticket result" if ask == "propose" else "ticket values")
        check(receipt["ticket"] == state["ticket"], "wrong task, proposal or permission")
        event: Data = {"action": state}
        if ask == "propose":
            answer = reply(receipt["result"])
            roots = []
            for raw in answer.get("proposals", []):
                try:
                    roots.append(load_expr(raw))
                except ValueError:
                    self._rejected += 1
            self._issued += 1
            self._asked.add(digest(state["rows"]))
            self._roots = tuple(dict.fromkeys(self._roots + tuple(roots)))
            event["admissible"] = len(roots)
            if "error" in answer:
                self._error = answer["error"]
        else:
            xs = state["inputs"]
            ys = receipt["values"]
            check(
                isinstance(ys, list)
                and len(ys) == len(xs)
                and all(type(y) is int and y in (0, 1) for y in ys),
                "need every independent reading",
            )
            check(all(x not in self._samples for x in xs), "repeated study word")
            if "forecast" in state:
                failures = [x for x, p, y in zip(xs, state["forecast"], ys) if p != y]
                event["mistakes"] = failures
                if not failures and state["purpose"] == "validate":
                    check(
                        self._candidate is not None and len(set(ys)) == 2,
                        "missing independent variation",
                    )
                    self._verified = self._candidate
            self._samples.update(zip(xs, ys))
        self._spent += state["cost"]
        self._chain = digest([self._chain, receipt])
        self._receipts.append(deepcopy(receipt))
        self._history.append(event)
        self._pending = None

    def result(self) -> Data:
        state = self.decide()
        origin = []
        if self.rule:
            base = local(min(map(len, self._samples)))
            for e in self.rule.features:
                origin.append(
                    "local"
                    if e in base
                    else "library"
                    if e in self.library
                    else "proposal"
                    if e in self._roots
                    else "derived"
                )
        return {
            **state,
            "scope": self.scope,
            "criterion": self.criterion,
            "old_collision": self._original,
            "evidence_size": len(self._samples),
            "prior_readings": self._first_size,
            "origin": origin,
            "malformed": self._rejected,
            "history": deepcopy(self._history),
            "receipts": deepcopy(self._receipts),
            "tip": self._chain,
        }
