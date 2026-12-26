"""Single-owner execution and recovery at durable operation boundaries."""

from __future__ import annotations

from pathlib import Path

from .files import Data, Refusal, directory, require
from .journal import Journal, open_journal
from .materials import MODES
from .planning import View, summary, ticket
from .target import Hook, Target, ticket_of

INVALIDATE = {
    "collect": {"collect"},
    "merge": {"merge"},
    "read": {"read"},
    "count": {"count"},
    "verify": {"verify"},
    "shared": {"count", "verify"},
}


def quiet(_op: str, _boundary: str) -> None:
    pass


def _held(book: Journal, reason: str) -> Data:
    return {
        **summary(book),
        "status": "reconcile",
        "reason": reason,
        "delivered": False,
        "choice": None,
    }


def _unsettled(book: Journal) -> bool:
    return bool(book.outstanding or (book.pending and book.pending["status"] == "sent"))


def _status(book: Journal, target: Target) -> Data:
    # Do not infer an effect from side channels before a permitted lookup.
    if _unsettled(book):
        return _held(book, "先核对原尝试")
    if book.pending:
        return {**summary(book), "status": "reserved", "choice": None, "delivered": False}
    return View(book, target).decide()


def _release(book: Journal) -> None:
    if book.pending and book.pending["status"] == "reserved":
        book.append("release", id=book.pending["id"])


def revise(location: Path, base: int, mode: str) -> Data:
    root = directory(location)
    with open_journal(root) as book:
        require(type(base) is int and base == book.revision, "修订冲突，请先读取当前版本")
        require(mode in MODES[book.job["task"]], "该委托不允许此修订")
        book.append("revise", base=base, mode=mode)
        return {**summary(book), "status": "revised", "delivered": False}


def invalidate(location: Path, group: str) -> Data:
    """Expire existing reports, including already-sent reads. A fresh measurement is allowed."""
    root = directory(location)
    with open_journal(root) as book:
        require(group in INVALIDATE, "未知的证据组")
        ids = [
            key
            for key, a in book.attempts.items()
            if a["op"] in INVALIDATE[group]
            and a["status"] in ("confirmed", "sent")
            and key not in book.invalid
        ]
        if ids:
            book.append("expire", group=group, ids=ids)
        return {**summary(book), "status": "expired", "changed": ids, "delivered": False}


def acknowledge(location: Path, key: str) -> Data:
    """Re-read a terminal receipt to test duplicate or conflicting notifications."""
    root = directory(location)
    with open_journal(root) as book:
        target = Target(root, book.job)
        require(key in book.attempts, "未知尝试")
        a = book.attempts[key]
        require(a["status"] in ("confirmed", "applied"), "该尝试尚无可重复的成功回执")
        entry = ticket_of(a)
        if a["op"] == "apply":
            target.check_live(entry)
        else:
            where, slot = target.locate(entry)
            require(
                where == "committed" and target.receipt(entry, slot) == a["result"], "重复回执和已有记录冲突"
            )
        return _status(book, target)


def _settle(book: Journal, target: Target, active: Data, hook: Hook, recovering: bool) -> None:
    entry = ticket_of(active)
    key, op = entry["id"], entry["op"]
    if op == "apply":
        if not recovering:
            target.perform(entry, hook)
        # This transition records a handle, not an assertion of acceptance.
        # No inspection of the target on recovery until the paid lookup.
        book.append("track", id=key)
    else:
        original = None
        current = True
        if op == "lookup":
            original = ticket_of(book.attempts[entry["ref"]])
        elif recovering:
            where, _ = target.locate(entry)
            if where == "pending":
                current = (
                    entry["revision"] == book.revision
                    and key not in book.invalid
                    and View(book, target).fingerprint == entry["basis"]
                )
        result = target.perform(
            entry, hook, recovering=recovering, current=current, original=original
        )
        book.append("receive", id=key, result=result)
    hook(op, "recorded")


def _advance(book: Journal, target: Target, hook: Hook, query: bool) -> Data | None:
    if _unsettled(book) and not query:
        return _held(book, "未开放原尝试查询，无法确认，禁止重发")
    if book.pending and book.pending["status"] == "sent":
        _settle(book, target, book.pending, hook, True)
        return None
    # A released reservation never authorized an effect. Finish moving any
    # preallocated slot out of the inbox, even after a crash during release.
    for attempt in book.attempts.values():
        if attempt["status"] == "released":
            target.retire_unused(ticket_of(attempt))
    view = None
    if book.outstanding:
        # Reconciliation is a retained obligation, including after cancellation
        # and loss of the evidence that once made the write permissible.
        if not book.pending and book.balance["available"] == 0:
            return _held(book, "确认原尝试还需一次额度")
        choice = "lookup"
    else:
        view = View(book, target)
        decision = view.decide()
        choice = decision["choice"]
        if book.pending and (
            book.pending["basis"] != view.fingerprint
            or choice != book.pending["op"]
            or book.pending["revision"] != book.revision
        ):
            _release(book)
            return None
        if decision["status"] == "ready":
            hook("deliver", "before")
            book.append("deliver", fingerprint=view.fingerprint)
            hook("deliver", "recorded")
            return view.decide()
        if choice is None:
            return decision
        if choice == "apply" and not query:
            return {**decision, "status": "blocked", "choice": None, "reason": "无法查单，不放行新的提交"}

    if book.pending is None:
        hook(choice, "before")
        entry = ticket(book, choice, view)
        book.append("reserve", ticket=entry)
        hook(choice, "reserved")
    else:
        entry = ticket_of(book.pending)
    require(entry["op"] == choice and entry["revision"] == book.revision, "在途尝试与当前决定不符")
    # The target does not accept authority from the plan alone.
    if choice == "apply":
        require(
            book.mode == "apply"
            and book.job["task"] == "review"
            and view
            and view.verified
            and view.draft == entry["draft"]
            and view.snapshot == entry["tree"]
            and entry["tree"] == book.job["source"]
            and not view.applied,
            "未取得该副本版本的有效核验或提交许可",
        )
    target.allocate(entry)
    if view is not None:
        # Reopen the inputs and recheck the approval at the last local boundary.
        require(View(book, target).fingerprint == entry["basis"], "派发前证据发生变化")
    book.append("send", id=entry["id"])
    hook(choice, "sent")
    _settle(book, target, entry, hook, False)
    return None


def run(
    location: Path, *, steps: int | None = None, query: bool = True, hook: Hook = quiet
) -> Data:
    """Run until delivery, a proven stop, or an optional operation boundary.

    One OS lock spans each decision/installation. Another owner may submit a
    revision only between operations. The next step reopens the journal.
    """
    root = directory(location)
    require(steps is None or (type(steps) is int and steps >= 0), "无效步数")
    completed = 0
    while True:
        with open_journal(root) as book:
            book.before_commit = hook
            target = Target(root, book.job)
            try:
                if steps is not None and completed >= steps:
                    return _status(book, target)
                decision = _advance(book, target, hook, query)
            except (Refusal, ValueError, KeyError, TypeError, OSError) as error:
                # Preserve pending work and consumption. No retry within this run.
                reason = str(error) if isinstance(error, Refusal) else "记录或文件异常，请核实受控副本"
                if _unsettled(book):
                    return _held(book, reason)
                return {
                    **summary(book),
                    "status": "conflict",
                    "reason": reason,
                    "choice": None,
                    "delivered": False,
                }
            if decision is not None:
                return decision
        completed += 1
