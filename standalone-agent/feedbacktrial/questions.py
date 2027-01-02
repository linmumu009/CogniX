"""A second reading of user-facing questions, hiding model, arm and primary score."""
from discovery.record import digest, load
from .campaign import retain
from .design import LIVE, check
from .score import LOCK, ANON


def sheet(rows):
    assignments = {}
    for v in rows:
        if v["op"] == "ask":
            q = dict(task=v["task"], question=v["question"])
            key = digest(q)[:16]
            check(assignments.setdefault(key, q) == q, "question identity")
    return dict(sorted(assignments.items()))


if __name__ == "__main__":
    rows = load(ANON)
    check(load(LOCK)["anonymous"] == digest(rows), "questions outside the locked endpoints")
    questions = sheet(rows)
    retain(LIVE / "questions.json", questions)
    print(len(questions), "unique questions")
