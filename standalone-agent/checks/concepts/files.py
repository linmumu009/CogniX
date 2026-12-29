"""Physical Markdown copies in a fresh directory. The subject sees no paths or bytes."""

from __future__ import annotations

from pathlib import Path
from random import Random
from tempfile import TemporaryDirectory

from concepts import Book

from .cases import Data, card, weighted
from .oracle import check_result, exercise, require


def material(seed: int) -> list[Data]:
    rng = Random(f"markdown.{seed}")
    jobs: list[Data] = []
    for n in (2, 3, 4, 5):
        t = card(rng, n, [weighted(rng, n, i) for i in range(n + 1)])
        jobs.append({"task": t, "mode": "review"})
    for mode, count in (
        ("ordinary", 24),
        ("idle_stage", 8),
        ("overwrite", 8),
        ("unchanged", 4),
        ("size", 4),
    ):
        for _ in range(count):
            n = rng.randint(6, 12)
            words = [
                weighted(
                    rng,
                    n,
                    rng.randrange(0, n + 1, 2) if mode == "unchanged" else rng.randrange(n + 1),
                )
                for _ in range(12)
            ]
            t = card(rng, n, words, 1, "byte-count" if mode == "size" else "inspection")
            for r in t["items"]:
                r["cost"] = 1
            t["budget"] = len(words)
            jobs.append({"task": t, "mode": mode, "stage": rng.randrange(n)})
    return jobs


def build(base: Path, job: Data) -> list[tuple[Path, Path]]:
    # Each pair of same-named articles has a different identity, but the
    # same byte length. Apply operations to the actual two payloads.
    for folder in ("first", "second", "export"):
        (base / folder).mkdir(parents=True)
    paths = []
    for item in job["task"]["items"]:
        filename = item["id"] + ".md"
        a, b, out = (base / k / filename for k in ("first", "second", "export"))
        for f, label in ((a, "A"), (b, "B")):
            f.write_text(f"# {filename}\n\nDocument {label} in {base.name}\n", encoding="utf8")
        left, right = a.read_bytes(), b.read_bytes()
        for i, flag in enumerate(item["x"]):
            if flag == "0" or (job["mode"] == "idle_stage" and i == job["stage"]):
                continue
            if job["mode"] == "overwrite":
                left = right
            else:
                left, right = right, left
        out.write_bytes(left)
        paths.append((a, out))
    return paths


def run(seed: int) -> tuple[Data, list[Data]]:
    b = Book()
    rows = []
    with TemporaryDirectory(prefix="concept-markdown-") as root:
        for job in material(seed):
            t = job["task"]
            mode = job["mode"]
            paths = build(Path(root) / t["scope"], job)
            seen: list[int] = []

            def measure(i: int) -> int:
                require(i not in seen, "repeated verification")
                seen.append(i)
                a, z = paths[i]
                if mode == "size":
                    return int(a.stat().st_size != z.stat().st_size)
                return int(a.read_bytes() != z.read_bytes())

            row: Data = {"mode": mode, "scope": t["scope"], "files": len(paths)}
            for arm, book in (("warm", b), ("cold", Book())):
                seen.clear()
                r, s = exercise(t, measure, book=book, inspect_views=True)
                require(seen == [a[0] for a in r["steps"]], "hidden reads")
                # A separate census after the stop is never supplied as evidence.
                truth = []
                for src, dst in paths:
                    original, final = src.read_text("utf8"), dst.read_text("utf8")
                    require(len(original.encode()) == len(final.encode()), "size leaked identity")
                    same_identity = original.split("Document ")[1] == final.split("Document ")[1]
                    truth.append(0 if mode == "size" else int(not same_identity))
                check_result(t, r["paid"], r["verdict"], truth)
                row[arm] = list(seen)
                if arm == "warm":
                    row["binding"] = r["verdict"]["binding"]["state"]
                    row["mismatches"] = sum(truth)
                if mode == "review":
                    b.commit(s)
                    break
            if mode == "size":
                require(row["binding"] == "none" and row["warm"] == row["cold"], "goal leakage")
            if mode in ("unchanged", "size"):
                require(
                    len(row["warm"]) == len(paths) and not row["mismatches"],
                    "unsupported clean result",
                )
            rows.append(row)
    require(b.inspect("inspection")["state"] == "tested", "no physical transfer")
    summary = {}
    for m in sorted({r["mode"] for r in rows}):
        part = [r for r in rows if r["mode"] == m]
        summary[m] = {
            "tasks": len(part),
            "items": sum(r["files"] for r in part),
            "warm": sum(len(r["warm"]) for r in part),
            "cold": None if m == "review" else sum(len(r["cold"]) for r in part),
            "differences": sum(r["mismatches"] for r in part),
        }
    return summary, rows
