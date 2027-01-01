"""A local experiment. Only this SQLite snapshot is ever published. No Checkout or Git writes."""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import asdict, replace
from pathlib import Path
from uuid import uuid4
import json
import sqlite3

from .core import Sample, Step, Ticket, assess, encode, stamp


def freeze(files):
    # A bundle is opaque JSON, never a set of paths to materialize on the host.
    if (
        type(files) is not dict
        or not files
        or any(type(k) is not str or not k or type(v) is not str for k, v in files.items())
    ):
        raise ValueError("invalid bundle")
    return encode(files)


def pack(t):
    return encode({**asdict(t), "rights": sorted(t.rights)})


def unpack(s):
    fields = json.loads(s)
    return Ticket(
        **{
            **fields,
            "rights": frozenset(fields["rights"]),
            "checks": tuple(map(tuple, fields["checks"])),
        }
    )


class Copy:
    """A trusted owner changes the ticket. A model sees only a detached snapshot."""

    def __init__(self, path):
        self.path = Path(path)

    @contextmanager
    def connection(self, write=False):
        con = sqlite3.connect(self.path, isolation_level=None, timeout=15)
        try:
            con.execute("PRAGMA synchronous=FULL")
            con.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield con
            con.commit()
        finally:
            con.close()

    @classmethod
    def start(cls, path, t, files):
        if stamp(files) != t.base:
            raise ValueError("base mismatch")
        payload = freeze(files)
        copy = cls(path)
        copy.path.touch(exist_ok=False)
        # Two workspaces can share observations without sharing delivery rights.
        t = replace(t, workspace=uuid4().hex + "@" + stamp(str(copy.path.resolve())))
        with copy.connection(True) as db:
            db.execute("CREATE TABLE state (ticket TEXT, files TEXT, approval TEXT)")
            db.execute("CREATE TABLE applied (before TEXT PRIMARY KEY, version TEXT, after TEXT)")
            db.execute("INSERT INTO state VALUES (?, ?, NULL)", (pack(t), payload))
        return copy

    def _read(self, db):
        key, payload, approval = db.execute("SELECT * FROM state").fetchone()
        t, files = unpack(key), json.loads(payload)
        if t.workspace.partition("@")[2] != stamp(str(self.path.resolve())):
            raise ValueError("foreign workspace")
        if t.base != stamp(files):
            raise ValueError("inconsistent snapshot")
        return t, files, approval

    def read(self):
        with self.connection() as db:
            return self._read(db)

    def revise(self, *, files=None, **changes):
        """Owner event. Even a change back to the old bytes invalidates old delivery rights."""
        if "workspace" in changes:
            raise ValueError("workspace identity is fixed")
        with self.connection(True) as db:
            t, current, _ = self._read(db)
            if files is None:
                files = current
            t = replace(t, epoch=t.epoch + 1, base=stamp(files), **changes)
            db.execute(
                "UPDATE state SET ticket=?, files=?, approval=NULL", (pack(t), freeze(files))
            )
            return t

    def approve(self, plan):
        with self.connection(True) as db:
            t, _, old = self._read(db)
            if (
                plan.ticket != t.key
                or t.plan != "approval"
                or plan.status != "ready"
                or not plan.note.strip()
                or old not in (None, plan.key)
            ):
                raise ValueError("wrong approval")
            db.execute("UPDATE state SET approval=?", (plan.key,))

    def retain(self, sample):
        """A scoped observation can add a check only under an explicit standing instruction."""
        with self.connection(True) as db:
            t, _, _ = self._read(db)
            if (
                type(sample) is not Sample
                or not t.reference
                or sample.ticket != t.key
                or sample.reference != t.reference
                or "lookup" not in t.rights
                or not sample.op
                or type(sample.value) is not str
            ):
                return None
            pair = (sample.op, sample.value)
            if "retain" in t.rights and pair not in t.checks:
                t = replace(t, epoch=t.epoch + 1, checks=(*t.checks, pair))
                db.execute("UPDATE state SET ticket=?, approval=NULL", (pack(t),))
            return t

    @staticmethod
    def _status(db, t, intent):
        if intent.action != "submit":
            return Step("hold", "not_a_submission")
        row = db.execute(
            "SELECT version,after FROM applied WHERE before=?", (intent.ticket,)
        ).fetchone()
        if not row:
            return None
        if row[0] != intent.version:
            return Step("refresh", "other_candidate")
        if row[1] != t.key or t.base != intent.version:
            return Step("refresh", "historical_effect")
        return Step("done", "confirmed")

    def status(self, intent):
        with self.connection() as db:
            t, _, _ = self._read(db)
            return self._status(db, t, intent) or Step("hold", "no_receipt")

    def commit(self, intent, files, facts, prepared=None, *, cut=lambda point: None):
        payload = freeze(files)
        candidate = json.loads(payload)
        if intent.action != "submit" or stamp(candidate) != intent.version:
            return Step("hold", "unbound_candidate")
        cut("before")
        with self.connection(True) as db:
            t, previous, approval = self._read(db)
            if prior := self._status(db, t, intent):
                return prior
            if candidate.keys() != previous.keys():
                return Step("hold", "file_scope")
            verdict = assess(t, intent, facts, prepared=prepared, approval=approval)
            if verdict.action != "commit":
                return verdict
            new = replace(t, epoch=t.epoch + 1, base=intent.version)
            db.execute("UPDATE state SET ticket=?, files=?, approval=NULL", (pack(new), payload))
            cut("between")
            db.execute("INSERT INTO applied VALUES (?, ?, ?)", (t.key, intent.version, new.key))
            cut("sealed")
        cut("after")
        return Step("done", "committed")
