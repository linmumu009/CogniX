"""Declared caller possibilities. Separate, read-only compatibility examples, never the patch."""
from __future__ import annotations

from functools import lru_cache
from itertools import product
from discovery.record import digest
from scope_agent.decision import Charter, Check, Reply
from .lab import read_jsonc

# These are experimental clients, not labels inferred from activity on a person's machine.
PROFILES = tuple(product((False, True), (False, True), ("free", "bytes", "quiet")))
TARGET = {"size": 11, "other": False}
PLAIN = '\ufeff{\n  // keep comment\n  "size":11, "other":false\n}\n'
STRIP = PLAIN.replace("// keep comment", "")
SPACED = PLAIN.replace('"size":11', '"size" : 11')
# Only pre-existing calibration outcomes are accessible. No arbitrary candidate
# or prospective edit can be submitted to the role checker.
EXAMPLES = {
    "note": (STRIP, False, True),
    "header": (PLAIN[1:], False, True),
    "repeat": (SPACED, True, True),
    "notify": (PLAIN, True, True),
    "export": (STRIP[1:], False, True),
    "rewrite": (SPACED[1:], True, True),
}
CHALLENGES = {
    "note": {"comments"},
    "header": {"bom"},
    "repeat": {"identical", "silent"},
    "notify": {"silent"},
    "export": {"comments", "bom"},
    "rewrite": {"identical", "silent", "bom"},
}


def permits(profile, output, noop, written):
    """The role harness consumes independent documents, not a field vector from the planner."""
    keep_comment, keep_bom, stable = profile
    if read_jsonc(output) != TARGET:
        return False
    if keep_comment and "// keep comment" not in output:
        return False
    if keep_bom and not output.startswith("\ufeff"):
        return False
    if noop and stable in ("bytes", "quiet") and PLAIN != output:
        return False
    return not (noop and stable == "quiet" and written)


def contact(i):
    def consult(key, name):
        p = PROFILES[i]
        sample = EXAMPLES[name]
        return Reply(
            key,
            name,
            not permits(p, *sample),
            not permits(p, *sample),
            permits(p, PLAIN, True, False),
            permits(p, PLAIN.replace("11", "21"), True, False),
        )

    return consult


def project(profile):
    note, marker, stable = profile
    return ("data",) + tuple(
        x
        for x, b in [
            ("comments", note),
            ("bom", marker),
            ("identical", stable != "free"),
            ("silent", stable == "quiet"),
        ]
        if b
    )


@lru_cache(None)
def charter():
    roles = tuple(project(p) for p in PROFILES)
    probes = tuple(
        Check(k, sum(1 << i for i, w in enumerate(roles) if affected.intersection(w)))
        for k, affected in CHALLENGES.items()
    )
    return Charter(
        "delegated JSONC caller", digest([EXAMPLES, TARGET, PROFILES]), roles, probes, True
    )
