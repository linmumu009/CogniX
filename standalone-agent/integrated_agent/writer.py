"""Isolated child. The entire input is an ordered list of exact compare-and-replace operations."""
from hashlib import sha256
from pathlib import Path
import json
import os
import re
import stat
import sys
import tempfile

CRASH = 82


def location(root, name):
    if (
        not isinstance(name, str)
        or not name.endswith(".js")
        or len(name) > 210
        or any(
            not re.fullmatch(r"[A-Za-z0-9_$-][A-Za-z0-9_$.-]*", part)
            or part.endswith(".")
            or re.fullmatch(r"(?i:aux|con|prn|nul|lpt\d|com\d)(?:\..*)?", part)
            for part in name.split("/")
        )
    ):
        raise ValueError("untrusted path")
    p = root / name
    if p.resolve() != p.absolute() or not p.resolve().is_relative_to(root.resolve()):
        raise ValueError("untrusted tree")
    return p


def fingerprint(p):
    info = p.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError("irregular source")
    return sha256(p.read_bytes()).hexdigest()


def run(root, batch, cut):
    if cut == "before":
        os._exit(CRASH)
    for i, (name, base, code) in enumerate(batch):
        p = location(root, name)
        if fingerprint(p) != base:
            raise ValueError("drift")
        with tempfile.NamedTemporaryFile(dir=p.parent, delete=False) as tmp:
            tmp.write(code.encode("utf8"))
            tmp.flush()
            os.fsync(tmp.fileno())
        if fingerprint(p) != base:
            raise ValueError("drift")
        os.replace(tmp.name, p)
        if cut == "between" and i == 0:
            os._exit(CRASH)
    if cut == "after":
        os._exit(CRASH)


if __name__ == "__main__":
    request = json.load(sys.stdin.buffer)
    run(Path.cwd(), request["batch"], request["cut"])
