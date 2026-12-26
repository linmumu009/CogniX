"""An append-only decision journal. Receipts live separately at the local target."""

from __future__ import annotations

import sqlite3
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path

from decision_agent.model import parse_json

from .files import Data, check_node, contained, encoded, owner, record, require, stamp


def create(root: Path, job: Data) -> None:
    path = contained(root, root / "journal.sqlite")
    require(not path.exists(), "已有任务记录")
    db = sqlite3.connect(path)
    try:
        with db:
            db.execute("CREATE TABLE head (job TEXT PRIMARY KEY, seq INTEGER, tail TEXT)")
            db.execute("CREATE TABLE log (seq INTEGER PRIMARY KEY, body BLOB, digest TEXT)")
            db.execute("INSERT INTO head VALUES (?,0,?)", (stamp(job), stamp(job)))
    finally:
        db.close()


class Journal:
    def __init__(self, db: sqlite3.Connection, job: Data) -> None:
        self.db = db
        self.job = job
        self.events: list[Data] = []
        self.last = stamp(job)
        self.revision = 1
        self.mode = str(job["mode"])
        self.spent = 0
        self.attempts: dict[str, Data] = {}
        self.pending: Data | None = None
        self.outstanding: str | None = None
        self.invalid: set[str] = set()
        self.delivery: str | None = None
        self.before_commit: Callable[[str, str], None] | None = None

        for seq, body, checksum in db.execute("SELECT seq,body,digest FROM log ORDER BY seq"):
            event = parse_json(body.decode())
            require(
                seq == len(self.events) + 1 and checksum == stamp([self.last, seq, event]),
                "事件不完整或顺序不符",
            )
            self.fold(event)
            self.last = checksum
        require(
            db.execute("SELECT job,seq,tail FROM head").fetchall()
            == [(stamp(job), len(self.events), self.last)],
            "委托版本或记录尾部不符",
        )

    @property
    def reserved(self) -> int:
        return int(bool(self.pending and self.pending["status"] == "reserved"))

    @property
    def balance(self) -> dict[str, int]:
        total = int(self.job["budget"])
        return {
            "limit": total,
            "spent": self.spent,
            "reserved": self.reserved,
            "available": total - self.spent - self.reserved,
        }

    def fold(self, event: Data) -> None:
        kind = event["type"]
        active = self.pending
        if kind in ("revise", "expire") and active and active["status"] == "reserved":
            # The revision and release must take effect in a single transaction.
            active["status"] = "released"
            self.pending = None
        if kind == "reserve":
            ticket = event["ticket"]
            key = ticket["id"]
            require(
                active is None
                and key == f"{len(self.attempts)+1:06d}"
                and ticket["job"] == self.job["id"]
                and ticket["revision"] == self.revision
                and ticket["ref"] == self.outstanding,
                "尝试身份、修订或关联不符",
            )
            self.attempts[key] = self.pending = {**ticket, "status": "reserved"}
        elif kind in ("release", "send", "receive", "track"):
            if active is None or event["id"] != active["id"]:
                raise ValueError("当前没有对应的在途尝试")
            if kind in ("release", "send"):
                require(active["status"] == "reserved", "不能重复派发或释放")
                if kind == "send":
                    self.spent += 1
                    active["status"] = "sent"
                else:
                    active["status"] = "released"
                    self.pending = None
            else:
                require(active["status"] == "sent", "没有已登记的派发")
                if kind == "track":
                    require(active["op"] == "apply" and self.outstanding is None, "无法跟踪该尝试")
                    self.outstanding = active["id"]
                    active["status"] = "unresolved"
                else:
                    result = event["result"]
                    active.update(status=result["status"], result=result)
                    if active["op"] == "lookup" and result["status"] == "confirmed":
                        require(
                            self.outstanding is not None and active["ref"] == self.outstanding,
                            "回执不属于待查的提交",
                        )
                        assert self.outstanding is not None
                        self.attempts[self.outstanding]["status"] = result["effect"]
                        self.outstanding = None
                self.pending = None
        elif kind == "revise":
            require(self.revision == event["base"] and not self.reserved, "修订冲突")
            self.revision += 1
            self.mode = event["mode"]
        elif kind == "expire":
            require(not self.reserved, "过期预留还未释放")
            self.invalid.update(event["ids"])
        elif kind == "deliver":
            require(not self.pending and not self.outstanding, "效果未明时不能交付")
            self.delivery = event["fingerprint"]
        else:
            raise ValueError("未知记录")
        require(self.balance["available"] >= 0, "预算透支")
        self.events.append(event)

    def append(self, event_type: str, **fields: object) -> None:
        event: Data = {"type": event_type, **fields}
        seq = len(self.events) + 1
        checksum = stamp([self.last, seq, event])
        # Refuse an illegal transition before making it durable. On any I/O
        # failure the owner closes this instance, never using its tentative state.
        active = self.pending
        self.fold(event)
        with self.db:
            self.db.execute("INSERT INTO log VALUES(?,?,?)", (seq, encoded(event), checksum))
            count = self.db.execute(
                "UPDATE head SET seq=?,tail=? WHERE seq=? AND tail=?",
                (seq, checksum, seq - 1, self.last),
            ).rowcount
            require(count == 1, "记录已改变")
            # Exercise rollback after both SQL writes but before COMMIT.
            if self.before_commit:
                if event_type == "reserve":
                    self.before_commit(event["ticket"]["op"], "commit-reserve")
                elif event_type == "deliver":
                    self.before_commit("deliver", "commit")
                elif active and event_type in ("send", "receive", "track"):
                    phase = "commit-send" if event_type == "send" else "commit-receipt"
                    self.before_commit(active["op"], phase)
        self.last = checksum


@contextmanager
def open_journal(root: Path) -> Iterator[Journal]:
    with owner(root):
        path = contained(root, root / "journal.sqlite")
        check_node(path, folder=False)
        for suffix in ("-journal", "-wal", "-shm"):
            contained(root, path.with_name(path.name + suffix))
        job = record(root, root / "job.json")
        require(job.get("format") == 1 and job.get("task") in ("packing", "review"), "无法识别任务格式")
        db = sqlite3.connect(path.as_uri() + "?mode=rw", uri=True, timeout=1)
        try:
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("PRAGMA synchronous=FULL")
            yield Journal(db, job)
        finally:
            db.close()
