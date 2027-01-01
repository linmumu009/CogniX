"""Restore the field order of the nested plan string while keeping the frozen data immutable."""
from __future__ import annotations
import argparse
from copy import deepcopy
from hashlib import sha256
import json
from checks.engineering.ledger import check, text_hash
from checks.tenth.ledger import call_id, load
from comparison.wire import encode
from .account import HERE, publish
from .second_edit import FROZEN, ROOT
from .second_review import data, execute, records, Replies, Runtime, digest, evidence

FILE = HERE / "second_order.json"


def keys(value):
    if isinstance(value, dict):
        yield list(value)
        for child in value.values():
            yield from keys(child)
    if isinstance(value, list):
        for child in value:
            yield from keys(child)


def arrange(value, order):
    it = iter(order)

    def walk(node):
        if isinstance(node, dict):
            names = next(it, None)
            check(
                isinstance(names, list) and len(names) == len(node) and set(names) == node.keys(),
                "different argument keys",
            )
            return {k: walk(node[k]) for k in names}
        if isinstance(node, list):
            return [walk(v) for v in node]
        return node

    result = walk(value)
    check(not list(it) and digest(result) == digest(value), "argument values changed")
    return result


def wire_hash(p):
    return sha256(encode({"plan": p}).encode("utf8")).hexdigest()


def capture():
    rows, physical = data()
    changes = {}
    used = []
    for row in rows:
        original = load(ROOT / (row["trial"]["key"] + ".json"))
        check(digest(row) == digest(original) and row == original, "different original trace")
        calls = row["stages"][0]["calls"]
        old = original["stages"][0]["calls"]
        for i, c in enumerate(calls):
            if "plan" not in c["reply"]:
                continue
            ref = call_id(c)
            source = load(ROOT / "calls" / (ref + ".reply"))
            check(source == physical[ref], "different physical reply")
            p = source["reply"]["plan"]
            check(encode(old[i]["reply"]["plan"]) == encode(p), "different proposal order")
            if encode(p) != encode(c["reply"]["plan"]):
                changes[ref] = dict(order=list(keys(p)), wire=wire_hash(p))
                if i + 1 < len(calls):
                    used.append(ref)
    result = dict(archive=text_hash(FROZEN), orders=changes, used=used)
    publish(FILE, result, True)
    print(len(changes), "different orderings,", len(used), "followed by another request")


def restored():
    meta = json.loads(FILE.read_bytes())
    check(meta["archive"] == text_hash(FROZEN), "different frozen bytes")
    rows, physical = data()
    seen = set()
    used = []
    for row in rows:
        current = deepcopy(row)
        calls = current["stages"][0]["calls"]
        for i, c in enumerate(calls):
            if "plan" not in c["reply"]:
                continue
            ref = call_id(c)
            if ref not in meta["orders"]:
                continue
            seen.add(ref)
            saved = meta["orders"][ref]
            plan = arrange(c["reply"]["plan"], saved["order"])
            check(
                plan == physical[ref]["reply"]["plan"] and wire_hash(plan) == saved["wire"],
                "proposal mismatch",
            )
            c["reply"]["plan"] = plan
            if i + 1 < len(calls):
                used.append(ref)
        check(current == row and digest(current) == digest(row), "changed frozen trace")
        yield current
    check(seen == meta["orders"].keys() and used == meta["used"], "wrong order inventory")


def replay():
    parents = {r["trial"]["key"]: r for r in records()}
    rt = Runtime()
    n = q = 0
    for row in restored():
        spec = row["trial"]
        got = execute(spec, parents[spec["origin"]], Replies(row), rt)
        check(digest(evidence(got)) == digest(evidence(row)), "different replay " + spec["key"])
        n += 1
        q += len(got["stages"][0]["calls"])
        if n % 8 == 0:
            print("replayed", n, q, flush=True)
    print(n, "verified second edits,", q, "verified questions")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--capture", action="store_true")
    if p.parse_args().capture:
        capture()
    else:
        replay()
