"""Import operator-supplied, independently checked historical rows as full audits."""

from __future__ import annotations

from decision_agent.model import fields
from inquiry.records import check

from .agent import Book
from .machines import Data


def import_reviews(book: Book, records: list[Data]) -> list[Data]:
    check(isinstance(records, list) and 1 <= len(records) <= 256, "需要完整复核记录数组")
    reports = []
    for event in records:
        fields(event, "review", "scope criterion fields observations")
        pairs = event["observations"]
        check(
            isinstance(pairs, list)
            and 1 <= len(pairs) <= 128
            and all(isinstance(p, list) and len(p) == 2 for p in pairs),
            "复核记录需要输入和二值读数",
        )
        task = {k: event[k] for k in ("scope", "criterion", "fields")}
        task["items"] = [{"id": str(i + 1), "x": p[0]} for i, p in enumerate(pairs)]
        task["budget"] = len(pairs)
        session = book.start(task)
        for pos, pair in enumerate(pairs):
            q = session.decide()["question"]
            check(q["item"] == str(pos + 1), "完整审查顺序不符")
            session.receive({"ticket": q["ticket"], "value": pair[1]})
        report = session.result()
        book.commit(session)
        reports.append(report)
    return reports
