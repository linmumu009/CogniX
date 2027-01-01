"""Prospective center letters, balanced across disjoint inquiry and assessment panels."""
from __future__ import annotations

from functools import lru_cache
import unicodedata

from checks.eleven.services import domains
from checks.eleven_boundary.inputs import panel, fresh
from checks.engineering.ledger import check
from discovery.record import digest, encode


@lru_cache(None)
def domain():
    return next(d for d in domains() if d.name == "fold")


@lru_cache(None)
def original():
    d = domain()
    return list(d.public + d.menu + d.holdout) + fresh(d) + panel(d)


@lru_cache(None)
def more():
    check(unicodedata.unidata_version == "14.0.0", "use Python 3.11 with Unicode 14.0.0")
    excluded = set("".join(x["s"] for x in original()))
    bands = [[], []]
    for n in range(0x110000):
        c = chr(n)
        if c in excluded or not unicodedata.category(c).startswith("L") or c.upper() == c.lower():
            continue
        special = len(c.upper()) > 1 or c.upper().lower() != c.lower()
        bands[special].append(c)
    for b in bands:
        b.sort(key=lambda x: digest(["alphabet-11", x]))
    items = []
    for i in range(32):
        center = bands[0][13 * i : 13 * (i + 1)] + bands[1][3 * i : 3 * (i + 1)]
        check(len(center) == 16, "small alphabet")
        for j, c in enumerate(sorted(center, key=lambda x: digest(["order", x]))):
            suffix = ("α", "a", "\u0300", " ")[j % 4]
            items.append(dict(s="W" + c + suffix))
    check(len(set(map(encode, items + original()))) == 815, "repeated input")
    return items
