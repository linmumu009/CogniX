"""A local transport for isolated JSON computations. The host never imports target code."""
import json
import subprocess
from pathlib import Path
from engineering.runner import NODE, ROOT, minimal_env
from discovery.record import digest, encode
from .domain import check

HERE = Path(__file__).resolve().parent
GUEST = HERE / "guest.cjs"
API = "return load('unit.js')(x);"


def program(source):
    return dict(api=API, files={"unit.js": source})


class Machine:
    """Preload inert text, then run each call in a fresh guest, including confirmations."""

    def __init__(self):
        self.proc = None
        self.serial = 0
        self.bindings = []
        self.count = 0

    def __enter__(self):
        self.proc = subprocess.Popen(
            [
                NODE,
                "--permission",
                "--allow-fs-read=" + str(ROOT),
                "--allow-fs-read=" + str(GUEST),
                str(GUEST),
            ],
            env=minimal_env(),
            cwd=ROOT,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return self

    def __exit__(self, exc_type, exc, tb):
        self.proc.stdin.close()
        try:
            outcome = self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()
            raise
        finally:
            self.proc.stdout.close()
        if exc is None:
            check(outcome == 0, "worker exit")

    def _rpc(self, **payload):
        self.serial += 1
        self.proc.stdin.write((encode(dict(seq=self.serial, **payload)) + "\n").encode("ascii"))
        self.proc.stdin.flush()
        line = self.proc.stdout.readline(32 * 1024 * 1024)
        check(line.endswith(b"\n"), "lost guest transport")
        seq, result = json.loads(line)
        check(seq == self.serial, "stale transport reply")
        return result

    def mount(self, programs):
        check(self._rpc(programs=programs) == len(programs), "could not bind modules")
        self.bindings = [digest(p) for p in programs]
        return tuple(self.bindings)

    def run(self, calls):
        check(
            0 < len(calls) <= 256
            and all(type(i) is int and 0 <= i < len(self.bindings) for i, _ in calls),
            "invalid guest batch",
        )
        batch = self._rpc(calls=calls)
        self.count += len(calls)
        check(len(batch) == len(calls), "short guest reply")
        for result, us in batch:
            check(
                type(us) is int
                and us >= 0
                and (
                    result.keys() == {"value"}
                    or (
                        result.keys() == {"error"}
                        and result["error"] in ("limit", "unfinished", "exception", "unreadable")
                    )
                ),
                "malformed observation",
            )
        return batch

    def compare(self, x):
        return self.run([(0, x), (1, x), (1, x), (0, x)])
