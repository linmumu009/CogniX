"""Offline, descriptive reanalysis of all primary starts. No new model behavior."""
from collections import Counter
from itertools import product

from checks.engineering.ledger import check
from checks.tenth.tickets import CASES
from checks.tenth_review.paired import entry, records

ARMS = ("independent", "minimal", "plain", "codex", "deepseek", "zcode")


def sample():
    blocks = {}
    for raw in records():
        trial = raw["trial"]
        if trial["wave"] == 3 or trial["arm"] not in ARMS:
            continue
        row = entry(raw)
        group = blocks.setdefault(row["block"], {})
        check(row["arm"] not in group, "duplicate arm")
        group[row["arm"]] = row
    check(len(blocks) == 32, "not the main comparison")
    counts = Counter(g[ARMS[0]]["h"] for g in blocks.values())
    check(len(counts) == 16 and set(counts.values()) == {2}, "wrong task weights")
    for group in blocks.values():
        check(set(group) == set(ARMS), "unmatched arm")
        check(len({(r["h"], r["opening"], tuple(r["cut"])) for r in group.values()}) == 1,
              "different starting conditions")
    return blocks


def strata(groups):
    # All flags are from the assigned tasks, not the observed outcome or runtime.
    for change, cut, shared in product((False, True), repeat=3):
        matched = {}
        for i, group in groups.items():
            row = group[ARMS[0]]
            if (len(CASES[row["h"]].steps) > 1, bool(row["cut"][1]), row["opening"]) == (
                    change, cut, shared):
                matched[i] = group
        yield (change, cut, shared), matched


def report(groups):
    print(" ".join(ARMS), " • each cell is successful deliveries / logical model calls")
    split = list(strata(groups))
    overlap = {i: g for (change, cut, _), batch in split if change and cut for i, g in batch.items()}
    other = {i: g for i, g in groups.items() if i not in overlap}
    for flags, batch in [("all", groups), *split, ("overlap", overlap), ("other", other)]:
        cells = []
        for arm in ARMS:
            ways = [g[arm] for g in batch.values()]
            correct = sum(r["ok"] for r in ways)
            calls = sum(r["calls"] for r in ways)
            cells.append(f"{correct}/{calls}" + ("*" if any(r["unmetered"] for r in ways) else ""))
        print(flags, len(batch), *cells, "blocks", ",".join(map(str, sorted(batch))))
    for label, batch in (("overlap", overlap), ("other", other)):
        for field in ("ok", "calls", "total_tokens"):
            diff = [i for i,g in batch.items() if g["independent"][field] != g["minimal"][field]]
            print(label, field, "different blocks", diff)
    print("independent vs minimal, by task (both openings)")
    for h in sorted({group[ARMS[0]]["h"] for group in groups.values()}):
        pairs = [(g["independent"], g["minimal"]) for g in groups.values()
                 if g["independent"]["h"] == h]
        check({a["opening"] for a, b in pairs} == {True, False}, "missing opening")
        effect = sum(int(a["ok"]) - int(b["ok"]) for a, b in pairs)
        full = sum(int(a["ok"] and a["all_stages"]) - int(b["ok"] and b["all_stages"])
                   for a, b in pairs if not (a["unmetered"] or b["unmetered"]))
        if effect or full:
            print(h, "final delta", effect, "all-stage delta excluding unknown usage", full)


if __name__ == "__main__":
    report(sample())
