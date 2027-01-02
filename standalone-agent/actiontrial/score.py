"""Score anonymous endpoints only. Do not import the campaign, connection, schedule or traces."""
from pathlib import Path

from discovery.record import digest, load, save
from .audit import grade, validate_rows

ROOT = Path(__file__).resolve().parent
BLIND = ROOT.parent / "runs" / "actiontrial-01" / "anonymous.json"
SCORES = ROOT / "batch" / "scores.json"
LOCK = ROOT / "batch" / "scoring.json"


def binding(rows, scores):
    validate_rows(rows)
    for row, score in zip(rows, scores, strict=True):
        if score["id"] != row["id"] or score["input"] != digest(row):
            raise ValueError("anonymous row mismatch")
    return dict(anonymous=digest(rows), scores=digest(scores), rows=len(rows))


def score():
    if SCORES.exists() or LOCK.exists():
        raise ValueError("already scored")
    rows = load(BLIND)
    if len(rows) not in (152, 176, 200):
        raise ValueError("missing anonymous endpoints")
    scores = grade(rows)
    result = binding(rows, scores)
    save(SCORES, scores)
    save(LOCK, result)
    print(result)


if __name__ == "__main__":
    score()
