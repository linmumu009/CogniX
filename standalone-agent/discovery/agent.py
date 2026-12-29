"""An auditable, single-owner agent across deployments. Rebuild from observations, not conclusions."""

from __future__ import annotations

from copy import deepcopy
from typing import Iterable

from concepts.task import Task
from decision_agent.model import fields, integer, name
from inquiry.records import check

from .campaign import Campaign, Inspection
from .experience import Experience
from .features import Data, Expr, component
from .learning import Laboratory
from .record import digest

FORMAT = "discovery-v1"


def upside(t: Task) -> int:
    """Optimistic bound, not an estimate of expected profit."""
    k = t.threshold
    if k is None or len(set(t.words)) < 2:
        return 0
    least = min(k, len(t.ids) - k + 1)
    return sum(t.costs) - sum(sorted(t.costs)[:least])


class Agent:
    def __init__(self) -> None:
        self._tip = digest(FORMAT)
        self._studies: dict[str, Laboratory] = {}
        self._experience: dict[str, Experience] = {}
        self._library: tuple[Expr, ...] = ()
        self._scopes: set[str] = set()
        self._events: list[Data] = []

    @property
    def version(self) -> str:
        return self._tip

    def begin(self, brief: Data, receipts: Iterable[Data] = ()) -> Session:
        check(len(self._events) < 128, "journal full")
        return Session(self, deepcopy(brief), receipts)

    def _append(self, event: Data) -> None:
        check(len(self._events) < 128, "journal full")
        self._tip = digest([self._tip, event])
        self._events.append(event)

    def invalidate(self, scope: str) -> None:
        check(scope in self._scopes, "unknown scope")
        self._append({"invalidate": scope})
        # Derived features may have been reused across criteria. Retire all
        # descendants, preserving the earlier evidence for review only.
        self._library = ()
        self._studies.clear()
        self._experience.clear()

    def commit(self, session: Session) -> None:
        check(session._parent == self._tip, "stale session")
        self._accept(deepcopy(session._brief), deepcopy(session._receipts))

    def _accept(self, brief: Data, receipts: list[Data]) -> None:
        s = self.begin(brief, receipts)
        report = s.result()
        check(report["status"] == "settled", "incomplete work")
        self._append({"brief": brief, "receipts": receipts})
        self._scopes.update(s._scopes)
        study = s._study
        if study and study.rule:
            combined = component(study.rule)
            extra = () if combined is None else (combined,)
            self._library = tuple(dict.fromkeys((*study.rule.features, *extra, *self._library)))[
                :12
            ]
            self._studies[s._criterion] = study
        if report["retired"]:
            self._studies.pop(s._criterion, None)
        if s._learn:
            self._experience[s._criterion] = s._past.revise(report["support"])

    def export(self) -> Data:
        return {"format": FORMAT, "tip": self._tip, "events": deepcopy(self._events)}

    @classmethod
    def load(cls, record: Data) -> Agent:
        fields(record, "archive", "format tip events")
        check(
            record["format"] == FORMAT
            and isinstance(record["events"], list)
            and len(record["events"]) <= 128,
            "invalid journal",
        )
        ag = cls()
        for event in deepcopy(record["events"]):
            if isinstance(event, dict) and "invalidate" in event:
                fields(event, "invalidation", "invalidate")
                ag.invalidate(name(event["invalidate"], "scope"))
            else:
                fields(event, "event", "brief receipts")
                check(isinstance(event["receipts"], list), "invalid receipt list")
                ag._accept(event["brief"], event["receipts"])
        check(record["tip"] == ag.version, "altered journal")
        return ag


class Session:
    def __init__(self, owner: Agent, brief: Data, receipts: Iterable[Data]):
        fields(brief, "brief", "work study")
        self._owner = owner
        self._parent = owner.version
        self._brief = brief
        self._tip = digest([self._parent, brief])
        self._receipts: list[Data] = []
        self._history: list[Data] = []
        self._pending: Data | None = None
        work = brief["work"]
        fields(work, "work", "present queue audit budget", "hazard")
        self._learn = "hazard" not in work
        criterion = Task.read(work["present"]).criterion
        self._past = owner._experience.get(criterion, Experience())
        self._work = {**work, "hazard": work.get("hazard", self._past.hazard())}
        # Validate the complete contract even when research is unauthorized.
        dry = Campaign(None, self._work)
        self._criterion = dry.present.criterion
        jobs = [dry.present, *dry.queue]
        self._scopes = {t.scope for t in jobs}
        check(not self._scopes & owner._scopes, "repeated scope")
        self._study = owner._studies.get(self._criterion)
        self._campaign: Campaign | None = None
        self._seed: list[str] = []
        self._seed_spent = 0
        self._potential = sum(map(upside, jobs))
        self._grant = brief["study"]
        g = self._grant
        fields(g, "study grant", "widths budget calls price")
        check(
            isinstance(g["widths"], list)
            and len(g["widths"]) <= 11
            and all(type(n) is int and 2 <= n <= 12 for n in g["widths"])
            and len(set(g["widths"])) == len(g["widths"]),
            "invalid control lengths",
        )
        widths = sorted(g["widths"])
        integer(g["budget"], "study budget")
        integer(g["price"], "call price", 1)
        check(integer(g["calls"], "call allowance") <= 2, "call cap")
        minimum = sum(1 << n for n in widths[:3])
        if dry.decide()["status"] == "blocked":
            self._campaign = dry
            self.reason = "blocked"
        elif self._study is not None:
            self.reason = "verified_history"
        elif len(widths) < 3 or widths[2] > 7 or g["budget"] < minimum:
            self.reason = "insufficient_grant"
        elif self._potential <= minimum:
            self.reason = "low_value"
        else:
            self.reason = "funded"
            self._seed = [format(i, f"0{n}b") for n in widths[:2] for i in range(1 << n)]
        for r in receipts:
            self.receive(r)

    def _fresh(self) -> None:
        check(self._owner.version == self._parent, "experience has changed")

    def _next(self) -> tuple[str, Data]:
        if self._seed and not self._seed_spent:
            return "seed", {
                "status": "observe",
                "purpose": "initial",
                "inputs": self._seed,
                "cost": len(self._seed),
            }
        if self.reason == "funded" and self._study:
            ask = self._study.decide()
            if ask["status"] in ("observe", "propose"):
                return "study", ask
        if self._campaign is None:
            self._campaign = Campaign(self._study, self._work)
        return "work", self._campaign.decide()

    def decide(self) -> Data:
        self._fresh()
        if self._pending is None:
            channel, q = self._next()
            data = {"channel": channel, **q}
            if q["status"] not in ("settled", "blocked"):
                data["ticket"] = digest([self._tip, channel, q])
            self._pending = data
        return deepcopy(self._pending)

    def receive(self, receipt: Data) -> None:
        state = self.decide()
        check(state["status"] not in ("settled", "blocked"), "already stopped")
        check(
            isinstance(receipt, dict) and state["ticket"] == receipt.get("ticket"),
            "task, history or budget changed",
        )
        channel, inner = self._next()
        if channel == "seed":
            fields(receipt, "initial readings", "ticket values")
            values = receipt["values"]
            check(
                isinstance(values, list) and len(values) == len(self._seed),
                "missing initial observations",
            )
            cost = len(self._seed)
            spec = {
                **self._grant,
                "budget": self._grant["budget"] - cost,
                "scope": "study-" + self._tip,
                "criterion": self._criterion,
                "observations": [[x, v] for x, v in zip(self._seed, values)],
                "opportunity": self._potential - cost,
            }
            self._study = Laboratory(spec, library=self._owner._library)
            self._seed_spent = cost
        else:
            target = self._study if channel == "study" else self._campaign
            assert target
            target.receive({**receipt, "ticket": inner["ticket"]})
        self._history.append(state)
        self._receipts.append(deepcopy(receipt))
        self._tip = digest([self._tip, receipt])
        self._pending = None

    def assignments(self) -> list[Inspection]:
        check(
            self.decide()["status"] == "dispatch" and self._campaign is not None, "orders not ready"
        )
        assert self._campaign
        return self._campaign.assignments()

    def result(self) -> Data:
        out = self.decide()
        study = self._study.result() if self._study else {}
        current = self.reason == "funded"
        study_cost = self._seed_spent + (study.get("spent", 0) if current else 0)
        if out["status"] == "settled":
            out["total"] += study_cost
        prior = self._campaign.result() if self._campaign else {}
        after = self._past.revise(out.get("support")) if self._learn else None
        return {
            **out,
            "risk": {
                "source": "experience" if self._learn else "fixed",
                "hazard": list(self._work["hazard"]),
                "updates": self._past.updates,
                "outside": self._past.missed,
                "next": after.hazard() if after else None,
            },
            "tip": self._tip,
            "study_reason": self.reason,
            "opportunity_ceiling": self._potential,
            "study_cost": study_cost,
            "study_calls": study.get("calls", 0) if current else 0,
            "tested": study.get("rule"),
            "component": self._component(),
            "origin": study.get("origin", []),
            "study_status": study.get("status"),
            "study_stop": study.get("reason"),
            "old_collision": study.get("old_collision"),
            "probes": prior.get("probes", []),
            "audit_history": prior.get("audit_history", []),
            "history": deepcopy(self._history),
            "receipts": deepcopy(self._receipts),
        }

    def _component(self) -> object:
        from .features import export

        rule = self._study.rule if self._study else None
        combined = component(rule) if rule else None
        return export(combined) if combined is not None else None
