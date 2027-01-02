"""Check the additional cases against the frozen, public-source controls only."""
from __future__ import annotations

from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import sys


sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
WORK = HERE.parent / "work"
sys.path.insert(0, str(HERE.parents[1]))
from engineering.runner import run_tests


def checked(path, digest):
    raw = path.read_bytes().replace(b"\r\n", b"\n")
    if sha256(raw).hexdigest() != digest:
        raise ValueError(f"snapshot mismatch: {path.name}")
    return json.loads(raw)


def main():
    public = checked(WORK / "public.json", "099d2cba45ee803057e77053ba0640f6c1922ccd9c7a64268af75ab1fb496724")
    private = checked(WORK / "private.json", "55e727bb8524b2ef89de82ee334976b2706c2c16fb0eeca7d79ecd6cf6998110")
    extra = checked(HERE / "cases.json", "8c5113a0217d2e9668a5a000d3ca3e22423697a140042a06edb9388c1f5e9ab5")
    if not set(public) == set(private) == set(extra) == {f"a{i}" for i in range(1, 7)}:
        raise ValueError("inconsistent project set")
    seen = set()
    for key in public:
        seen.update(public[key]["public"].values())
        seen.update(private[key]["hidden"].values())
    total = 0
    for key, tests in extra.items():
        if len(tests) != 14 or tests.keys() & (public[key]["public"].keys() | private[key]["hidden"].keys()):
            raise ValueError(f"{key}: count or label overlap")
        for name, body in tests.items():
            if body in seen or not body.startswith("const fn = load('target.js');"):
                raise ValueError(f"{key}/{name}: duplicate or invalid body")
            seen.add(body)
        old = Counter(run_tests(public[key]["files"], tests).values())
        fixed = run_tests(private[key]["reference"], tests)
        bad = {k: v for k, v in fixed.items() if v != "pass"}
        if bad or fixed.keys() != tests.keys():
            raise ValueError(f"{key}: reference or guest failure {bad}")
        if set(old) - {"pass", "mismatch", "exception"} or not old["mismatch"] or not old["pass"]:
            raise ValueError(f"{key}: need both a concrete mismatch and a compatibility control: {old}")
        print(f"{key}  initial: {old['pass']} pass, {old['mismatch']} mismatch, {old['exception']} exception"
              f"  reference: {len(fixed)} pass")
        total += len(fixed)
    print(f"{total} additional checks verified; primary acceptance unchanged.")


if __name__ == "__main__":
    main()
