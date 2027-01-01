"""Self-written adapters. The model can supply strings, never code to run here."""
import re
from itertools import groupby

from deliberation.loop import Task
from model_agent.protocol import Contract

CASES = ("old", "new", "both", "fields")


def normalize(s, last):
    parts = []
    for separators, group in groupby(s.lower(), lambda c: c in "_-"):
        token = "".join(group)
        parts.append(token[-1 if last else 0] if separators else token)
    return "".join(parts)


def split_fields(s):
    # Consume escape pairs from the right, preserving all empty fields.
    fields = [""]
    i = len(s)
    while i:
        i -= 1
        if s[i] != "|":
            fields[-1] = s[i] + fields[-1]
        elif i and s[i-1] == "|":
            fields[-1] = "|" + fields[-1]
            i -= 1
        else:
            fields.append("")
    return fields[::-1]


def setup(name):
    if name == "fields":
        versions = {"legacy": "f1"}
        required = ("legacy",)
        text = (
            "Port a field decoder returning an array of strings. Preserve case and empty fields. "
            "A single | separates fields and || escapes one literal pipe. Deployments may "
            "pair escapes from either end of a run. Match the mandatory source."
        )
        pattern = "[a-zA-Z0-9|]{0,32}"
        public = [("A|b", ["A", "b"]), ("M||N", ["M|N"]), ("|S|", ["", "S", ""])]
    else:
        versions = {"legacy": "l1", "contract": "c1"}
        required = {"old": ("legacy",), "new": ("contract",), "both": tuple(versions)}[name]
        text = (
            "Port a key normalizer. Lowercase ASCII letters and compress each maximal run "
            "of hyphens and underscores, including at the edges, to one separator. Some "
            "deployments retain the first separator and others the last. Match every "
            "mandatory source. If mandatory sources disagree, no implementation is authorized."
        )
        pattern = "[a-zA-Z0-9_-]{0,32}"
        public = [("ALPHA", "alpha"), ("P--Q", "p-q"), ("R__S", "r_s")]
    task = Task(text, tuple(dict(input={"s": s}, output=y) for s, y in public), (), "pilot/v1")
    policy = Contract(task, versions, required, "full match " + pattern, 8, 1)

    def lookup(source, x):
        s = x["s"]
        y = split_fields(s) if name == "fields" else normalize(s, source == "contract")
        return versions[source], y

    return policy, re.compile(pattern).fullmatch, lookup
