"""Read only an anonymous list and the sealed ordered score array. Never overwrite grades."""
from argparse import ArgumentParser
from pathlib import Path

from discovery.record import digest, encode, load
from fieldtrial.judge import check
from fieldtrial.judge.preflight import engine
from . import _grade, validate_rows


def replay(rows, scores, *, v8=False):
    validate_rows(rows)
    check(type(scores) is list and len(rows) == len(scores), "score count")
    for row, score in zip(rows, scores, strict=True):
        check(score["input"] == digest(row) and row["id"] == score["id"], "anonymous input mismatch")
    with engine(v8) as (runner, stats):
        actual = _grade(rows, runner, workers=1 if v8 else 4)
    check(digest(actual) == digest(scores), "score replay mismatch")
    return dict(stats, rows=len(rows), inputs=digest(rows), scores=digest(actual))


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("anonymous", type=Path)
    parser.add_argument("scores", type=Path)
    parser.add_argument("--v8", action="store_true")
    args = parser.parse_args()
    print(encode(replay(load(args.anonymous), load(args.scores), v8=args.v8)))


if __name__ == "__main__":
    main()
