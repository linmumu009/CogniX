"""Physical, numbered source copies. Reconcile from a durable intent, not the last message."""
from __future__ import annotations
from hashlib import sha256
from pathlib import Path
import subprocess
import sys
from discovery.record import encode, digest, save, load
from engineering.runner import minimal_env
from engineering.workspace import revision
from .writer import location, CRASH

WRITER = Path(__file__).resolve().with_name("writer.py")


def sha(s):
    return sha256(s.encode()).hexdigest()


def stamps(files):
    return {n: sha(v) for n, v in files.items()}


class Conflict(Exception):
    pass


class Copy:
    """Private to one trial. Reject any foreign change, including outside the edit's file set."""

    def __init__(self, folder: Path, files: dict):
        if not files or len(set(k.casefold() for k in files)) != len(files):
            raise ValueError("ambiguous tree")
        self.folder = folder.resolve()
        self.root = self.folder / "src-copy"
        self.root.mkdir()
        self.names = list(files)
        self.paths = [location(self.root, n) for n in files]
        for p, source in zip(self.paths, files.values(), strict=True):
            p.parent.mkdir(exist_ok=True, parents=True)
            with p.open("xb") as stream:
                stream.write(source.encode())
        self.sequence = 0
        self.baseline = self.current = files.copy()
        self.pending = None
        self.log = []

    def inspect(self):
        items = {
            p.relative_to(self.root).as_posix() for p in self.root.rglob("*") if not p.is_dir()
        }
        if items != set(self.names):
            raise Conflict("scope drift")
        result = {}
        for name, p in zip(self.names, self.paths, strict=True):
            if p.is_symlink() or p.stat().st_nlink != 1:
                raise Conflict("irregular source")
            result[name] = p.read_bytes().decode()
        return result

    def begin(self, files, authority, cut=""):
        if (
            self.pending
            or list(files) != self.names
            or cut not in ("", "before", "between", "after")
        ):
            raise ValueError("bad write intent")
        if self.inspect() != self.current:
            raise Conflict("stale write")
        edits = [[n, sha(v), files[n]] for n, v in self.current.items() if v != files[n]]
        if not edits:
            raise ValueError("empty write")
        if cut == "between" and len(edits) == 1:
            cut = "after"
        obj = {
            "scope": authority,
            "base": revision(self.current),
            "final": revision(files),
            "edits": edits,
        }
        path = self.folder / f"intent-{self.sequence}.json"
        self.sequence += 1
        save(path, obj)
        self.pending = (path, digest(obj))
        self.log.append({"intent": digest(obj), "files": [e[0] for e in edits], "cut": cut})
        return self._execute(edits, authority, cut)

    def _execute(self, batch, authority, cut):
        proc = subprocess.run(
            [sys.executable, "-I", "-B", "-S", str(WRITER)],
            cwd=self.root,
            input=encode(dict(batch=batch, cut=cut)).encode(),
            env=minimal_env(),
            timeout=18,
            capture_output=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        self.log.append({"exit": proc.returncode, "sent": [e[0] for e in batch]})
        if proc.returncode == CRASH and cut:
            return "unknown"
        if proc.returncode or cut:
            raise Conflict("write conflict")
        state = self.status(authority)
        if state != "written":
            raise Conflict("no write receipt")
        return state

    def intent(self, authority):
        if not self.pending:
            raise ValueError("no pending operation")
        path, binding = self.pending
        data = load(path)
        if (
            digest(data) != binding
            or data["scope"] != authority
            or revision(self.current) != data["base"]
        ):
            raise Conflict("stale or altered intent")
        return data

    def reconcile(self, authority):
        data = self.intent(authority)
        seen = self.inspect()
        before = stamps(self.current)
        after = self.current.copy()
        missing = []
        for n, b, s in data["edits"]:
            if before[n] != b:
                raise Conflict("invalid intent")
            after[n] = s
            if seen[n] != s:
                missing.append([n, b, s])
        if revision(after) != data["final"] or any(
            seen[n] not in (after[n], self.current[n]) for n in seen
        ):
            raise Conflict("external write")
        return seen, missing

    def status(self, authority):
        seen, missing = self.reconcile(authority)
        if not missing:
            self.current = seen
            self.pending = None
            state = "written"
        else:
            state = "absent" if seen == self.current else "partial"
        self.log.append({"observed": state, "remaining": [e[0] for e in missing]})
        return state

    def retry(self, authority):
        _, missing = self.reconcile(authority)
        if not missing:
            return self.status(authority)
        return self._execute(missing, authority, "")

    def finish(self):
        if self.pending or self.inspect() != self.current:
            raise Conflict("no clean handoff")
        return revision(self.current)
