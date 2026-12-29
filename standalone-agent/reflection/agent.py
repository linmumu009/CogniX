"""Replay-protected extension of the frozen discovery agent, with scoped error patterns."""

from __future__ import annotations

from copy import deepcopy
from typing import Iterable

from discovery.agent import Agent as Original, FORMAT, Session
from discovery.campaign import Campaign
from discovery.record import Data, digest
from inquiry.records import check
from .errors import Concern, LearnedAudit, discover

VERSION = "reflection-v1"


class FollowUp(Session):
    """Install the expanded audit only for a previously verified, still active rule."""

    def _next(self) -> tuple[str, Data]:
        study = self._study
        owner = self._owner
        if (
            self._campaign is None
            and self.reason == "verified_history"
            and study
            and study.rule
            and isinstance(owner, Agent)
        ):
            prior = owner.match(self._criterion)
            if prior:
                campaign = Campaign(study, self._work)
                if campaign._rule is not None:
                    campaign._audit = LearnedAudit(
                        study.rule,
                        campaign.present,
                        campaign.queue,
                        campaign._allowed,
                        campaign._hazard,
                        prior,
                    )
                self._campaign = campaign
        return super()._next()


class Agent(Original):
    def __init__(self) -> None:
        super().__init__()
        self._concerns: tuple[Concern, ...] = ()
        self._last: tuple[Data, Data] | None = None

    def begin(self, brief: Data, receipts: Iterable[Data] = ()) -> Session:
        check(len(self._events) < 128, "journal full")
        return FollowUp(self, deepcopy(brief), receipts)

    def match(self, criterion: str) -> tuple[Concern, ...]:
        return tuple(c for c in self._concerns if c.criterion == criterion)

    def concerns(self) -> list[Data]:
        return [c.describe() for c in self._concerns]

    def latest_contradiction(self) -> tuple[Data, Data] | None:
        return deepcopy(self._last)

    def _accept(self, brief: Data, receipts: list[Data]) -> None:
        # Derive from actual receipts before changing any state. The base commit
        # independently verifies freshness, completion and updates the old journal.
        report = self.begin(brief, receipts).result()
        check(report["status"] == "settled", "incomplete work")
        event = {"brief": brief, "receipts": receipts}
        item = discover(brief["work"], report, digest([self.version, event]))
        super()._accept(brief, receipts)
        self._last = (brief["work"], report) if report["retired"] else None
        if item:
            others = tuple(
                c
                for c in self._concerns
                if (c.criterion, c.tested, c.residual)
                != (item.criterion, item.tested, item.residual)
            )
            self._concerns = (item, *others)[:4]

    def invalidate(self, scope: str) -> None:
        super().invalidate(scope)
        self._last = None
        self._concerns = ()

    def export(self) -> Data:
        return {**super().export(), "format": VERSION}

    @classmethod
    def load(cls, record: Data) -> Agent:
        check(record.get("format") == VERSION, "wrong reflection archive")
        owner = super().load({**record, "format": FORMAT})
        assert isinstance(owner, cls)
        return owner

    @classmethod
    def resume_original(cls, record: Data) -> Agent:
        """An older history must validate under both policies before it can migrate."""
        Original.load(record)
        return cls.load({**record, "format": VERSION})
