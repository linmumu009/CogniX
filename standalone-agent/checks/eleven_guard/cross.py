"""Uncouple two switches of six earlier services. No new model prompts."""
from __future__ import annotations

import csv
from dataclasses import replace
from fnmatch import fnmatchcase
import posixpath
import re
import unicodedata
from urllib.parse import parse_qsl

from checks.eleven.services import domains, reference
from checks.eleven_extra.campaign import grant
from checks.engineering.ledger import check
from discovery.record import encode, digest

CROSSED = ("path", "lines", "query", "csv", "fold", "glob")


def switches(name, x, a, b):
    s = x["s"]
    if name == "path":
        v = posixpath.normpath(s)
        if a and v.startswith("/"):
            v = "/" + v.lstrip("/")
        return v + "/" if b and s.endswith("/") and v != "/" else v
    if name == "lines":
        if a:
            pieces = re.split(r"\r\n?|\n", s)
        else:
            pieces = re.split(r"\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]", s)
        if not b and pieces[-1] == "":
            pieces.pop()
        return pieces
    if name == "query":
        pairs = parse_qsl(s.replace("+", "%2B") if a else s, keep_blank_values=not b)
        return [list(pair) for pair in pairs]
    if name == "csv":
        return next(csv.reader([s], skipinitialspace=bool(a), escapechar="\\" if b else None))
    if name == "fold":
        raw = unicodedata.normalize("NFKD" if a else "NFD", s)
        raw = raw.casefold() if b else raw.lower()
        return "".join(c for c in raw if unicodedata.category(c) != "Mn")
    if name == "glob":
        p = x["pattern"]
        if b and s.startswith(".") and not p.startswith("."):
            return False
        return fnmatchcase(s.lower(), p.lower()) if a else fnmatchcase(s, p)
    raise ValueError(name)


def cross(name, m, x):
    return switches(name, x, m, 1 - m)


def deployments():
    for d in domains():
        if d.name in CROSSED:
            for m in (0, 1):
                yield d, m


def condition(d, m):
    task = replace(d.task(m), source=digest(["cross", d.name, m, 1 - m]))
    check(
        all(encode(r["output"]) == encode(cross(d.name, m, r["input"])) for r in task.public),
        "wrong public example",
    )
    allowed = {encode(x) for x in d.public + d.menu}

    def lookup(x):
        check(encode(x) in allowed, "unlicensed question")
        return task.source, cross(d.name, m, x)

    field, prefix, permits, _ = grant(d, m)

    def extra(x):
        check(permits(x) or encode(x) == encode(d.public[0]), "unlicensed extension")
        return task.source, cross(d.name, m, x)

    return task, lookup, (field, prefix, permits, extra)
