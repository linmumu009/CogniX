"""Local-only credential boundary. Each registered call has at most one transport attempt."""
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from crossover.ledger import Ledger, connections
from decision_agent.cognix import _runtime
from decision_agent.model import parse_json
from discovery.record import save, digest
from engineering.bridge import safe
from fieldtrial.contract import HEADER
from .design import CAP, HERE, LIVE, MODELS, check


def send(model, route, q):
    check(q["text"].startswith(HEADER) and model in MODELS, "invalid dispatch")
    env = {
        k: v
        for k, v in os.environ.items()
        if k.upper()
        in {
            "APPDATA",
            "LOCALAPPDATA",
            "USERPROFILE",
            "SYSTEMROOT",
            "WINDIR",
            "SYSTEMDRIVE",
            "TEMP",
            "TMP",
            "TMPDIR",
            "HOME",
            "USER",
            "USERNAME",
            "LANG",
            "PATH",
        }
    }
    with TemporaryDirectory(prefix="action-") as tmp:
        stub = Path(tmp) / "in.json"
        save(stub, dict(model=model, route=route, request=q))
        env["ACTIONTRIAL_INPUT"] = str(stub)
        try:
            proc = subprocess.run(
                [str(_runtime()), str(HERE / "desktop.cjs")],
                cwd=HERE,
                env=env,
                timeout=390,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except (OSError, subprocess.TimeoutExpired):
            return {"error": "unresolved"}
    prefix = b"ACTIONTRIAL_RESULT "
    lines = [line[len(prefix) :] for line in proc.stdout.splitlines() if line.startswith(prefix)]
    if proc.returncode or len(lines) != 1 or len(lines[0]) > 185000:
        return {"error": "bridge"}
    try:
        response = parse_json(lines[0].decode("utf8"))
        if (
            isinstance(response, dict)
            and safe(response)
            and set(response)
            <= {
                "data",
                "wire",
                "reported",
                "tokens",
                "cached",
                "reasoning",
                "items",
                "echo",
                "ms",
                "input",
                "output",
                "error",
            }
        ):
            return response
    except (ValueError, UnicodeError, RecursionError):
        pass
    return {"error": "redacted"}


def open_book(seal):
    # Reuse the exclusive, fsync-before-send ledger but never a previous batch's working directory.
    return Ledger(LIVE, digest(seal), connections(MODELS), CAP, transport=send)
