"""Independent finite-language and erasure audits."""

from __future__ import annotations

from collections import Counter
from itertools import product
import json
from pathlib import Path
from random import Random

from concepts.handoff import certify, derive, recover
from concepts.machines import programs
from checks.inquiry.cases import erasures

from .oracle import Data, evaluate, require
from .study import digest

ROOT = Path(__file__).resolve().parents[2]
ORIGINAL = ROOT / "checks/inquiry/sealed.json"


def independent() -> dict[tuple[int, ...], int]:
    # No BFS canonicalization or minimizer. Enumerate even inaccessible states,
    # isomorphic graphs and equivalent outputs, quotient by finite language.
    levels = [bin(i)[3:] for i in range(1, 64)]
    groups = [(len(x), x.count("1")) for x in levels]
    best: dict[tuple[int, ...], int] = {}
    for size in range(1, 4):
        for links in product(range(size), repeat=2 * size):
            states = [0]
            for j in range(31):
                origin = states[j]
                states.extend((links[origin], links[size + origin]))
            for mask in range(1 << size):
                values = tuple((mask >> s) & 1 for s in states)
                if len(set(zip(groups, values))) == len(set(groups)):
                    best.setdefault(values, size)
    return best


def audit_programs() -> Data:
    expected = independent()
    seen = set()
    proved = 0
    for machine in programs():
        desc = machine.describe()
        language = tuple(evaluate(desc, bin(i)[3:]) for i in range(1, 64))
        require(
            language not in seen and expected[language] == len(machine.step),
            "nonminimal or duplicate",
        )
        seen.add(language)
        # A repeated state pair in a shortest bad path could be removed.
        # Use weight neighbors instead of reimplementing the agent's pair search.
        first = None
        for n in range(1, 2 * len(machine.step) ** 2 + 1):
            row = [evaluate(desc, "1" * k + "0" * (n - k)) for k in range(n + 1)]
            if any(x == y for x, y in zip(row, row[1:])):
                first = n
                break
        proof = certify(machine)
        require(proof["all_widths"] == (first is None), "wrong erasure guarantee")
        if first is None:
            proved += 1
        else:
            a, b = proof["pair"]
            require(
                len(a) == len(b) == first and sum(i != j for i, j in zip(a, b)) == 1, "bad pair"
            )
            require(evaluate(desc, a) == evaluate(desc, b), "unsupported counterexample")
    require(seen == expected.keys(), "missing languages")
    return {
        "by_states": dict(Counter(str(s) for s in expected.values())),
        "certified": proved,
        "refuted": len(expected) - proved,
    }


def audit_handoff() -> Data:
    manifest = json.loads(ORIGINAL.read_text("utf8"))
    require(
        digest(manifest) == "104bd13edaa35d139bccb8c8245698a17f7a717d709a069568f4c3544c9ac113",
        "changed A/B experiment",
    )
    sources = []
    for r in manifest["rounds"].values():
        cases = list(erasures(r["seed"]))
        require(digest(cases) == r["handoffs"], "not the archived obligations")
        sources.append([t for t in cases if t["lost"] == 1])
    keys = set()
    for tasks in sources:
        partial = derive(tasks[:1])
        require(partial["status"] == "ambiguous" and "program" not in partial, "overfit one width")
        q = partial["research"]
        a, b = [next(m for m in programs() if m.key == key) for key in q["programs"]]
        require(a.run(q["input"]) != b.run(q["input"]), "ineffective research question")
        for size in (2, 5):
            result = derive(tasks[:size])
            require(result["status"] == "certified", "missing symbolic transfer")
            keys.add(result["program"]["id"])
    require(len(keys) == 1, "action name or record order changed the concept")
    m = next(m for m in programs() if m.key in keys)
    counts: Counter[str] = Counter()
    for n in range(1, 11):
        for j in range(1 << n):
            word = format(j, f"0{n}b")
            tag = m.run(word)
            require(tag == j.bit_count() % 2, "unexpected orientation")
            for i in range(n):
                result = recover(m, word[:i] + "?" + word[i + 1 :], tag)
                require(result["word"] == word, "incorrect reconstruction")
                counts["unseen_7_to_10" if n > 6 else "one_to_six"] += 1
    rng = Random(19)
    for n in (31, 257, 1024, 10000):
        x = "".join(rng.choices("01", k=n))
        for i in (0, n // 2, n - 1):
            result = recover(m, x[:i] + "?" + x[i + 1 :], m.run(x))
            require(result["word"] == x, "long reconstruction")
            counts["long"] += 1
    require(recover(m, "??", 0)["status"] == "unknown", "two missing fields")
    return {
        "program": m.describe(),
        "recoveries": dict(counts),
        "proof": certify(m),
        "earlier_rounds": len(sources),
    }


def fixed() -> Data:
    return {"programs": audit_programs(), "handoff": audit_handoff()}
