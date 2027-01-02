"""Blind judge boundary. Do not import the trials, schedules, measurements or model profiles."""
from pathlib import Path
from discovery.record import load, save, digest
from .audit import grade

ROOT = Path(__file__).resolve().parent
ANON = ROOT.parent / "runs/feedbacktrial-01/anonymous.json"
SCORES = ROOT / "batch/scores.json"
LOCK = ROOT / "batch/scoring.json"


def binding(rows, scores):
    if len(rows) != 552 or len({r["id"] for r in rows}) != 552:
        raise ValueError("wrong endpoint count")
    for r, s in zip(rows, scores, strict=True):
        if s["id"] != r["id"] or s["input"] != digest(r):
            raise ValueError("invalid score binding")
    return dict(anonymous=digest(rows), scores=digest(scores), rows=len(rows))


if __name__ == "__main__":
    if SCORES.exists() or LOCK.exists():
        raise ValueError("score lock present")
    rows = load(ANON)
    scores, _ = grade(rows, v8=False)
    seal = binding(rows, scores)
    save(SCORES, scores)
    save(LOCK, seal)
    print("frozen", seal)
