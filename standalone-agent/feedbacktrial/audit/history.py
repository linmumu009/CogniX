"""Replay only the b endpoints in the published actiontrial archive."""
from argparse import ArgumentParser
from discovery.record import digest, encode, load
from fieldtrial.judge import check
from . import HISTORY, ROOT, grade


def replay(*, v8=False):
    folder = ROOT.parent / "actiontrial" / "batch"
    expected = [s for s in load(folder / "scores.json") if s["task"] in HISTORY]
    indexed = {s["id"]: s for s in expected}
    check(len(indexed) == len(expected) == 72 and {s["task"] for s in expected} == HISTORY,
          "historical score inventory")
    endpoints = {}
    for group in load(folder / "records.json")["records"]:
        for row in group["rows"]:
            uid = row["id"]
            if uid in indexed:
                check(uid not in endpoints, "duplicate historical endpoint")
                item = {k: row[k] for k in ("id", "op", "files", "question")}
                item["task"] = indexed[uid]["task"]
                check(digest(item) == indexed[uid]["input"], "historical input binding")
                endpoints[uid] = item
    check(endpoints.keys() == indexed.keys(), "missing historical endpoint")
    scores, stats = grade([endpoints[uid] for uid in indexed], v8=v8)
    check(encode(scores) == encode(expected), "historical score drift")
    return dict(stats, matched=len(scores), scores=digest(scores))


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--v8", action="store_true")
    print(encode(replay(v8=parser.parse_args().v8)))
