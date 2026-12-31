"""Change one expression per variant, sample without using any observation or label."""

from __future__ import annotations

from pathlib import Path
import subprocess

from checks.engineering.ledger import check, binary_hash
from checks.premises.tasks import HOME
from decision_agent.model import parse_json
from discovery.record import digest, encode
from engineering.runner import NODE, minimal_env
from premise_agent.search import introduced

HERE = Path(__file__).resolve().parent
TYPESCRIPT = "3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675"
CAP = 12


def parser():
    for base in (HERE, HOME, HOME.parent):
        p = base / "node_modules" / "typescript" / "lib" / "typescript.js"
        if p.is_file():
            check(binary_hash(p) == TYPESCRIPT, "unrecognized parser binary")
            return p
    raise FileNotFoundError("TypeScript 5.9.3 needed for the optional mutation audit")


def request(spec, before, source):
    def basic(s):
        if "type" in s:
            return s["type"]
        if "enum" in s:
            return sorted({type(v).__name__ for v in s["enum"]})
        return ["union"] + sorted(map(encode, s["anyOf"]))

    return {
        "source": source,
        "lines": sorted(introduced(before, source)),
        "types": {k: encode(basic(v)) for k, v in sorted(spec["properties"].items())},
    }


def candidates(requests):
    parser_path = parser()
    path = HERE / "variants.cjs"
    out = subprocess.run(
        [
            NODE,
            "--permission",
            "--allow-fs-read=" + str(path),
            "--allow-fs-read=" + str(parser_path),
            str(path),
            str(parser_path),
        ],
        cwd=HERE,
        input=encode(requests).encode(),
        capture_output=True,
        timeout=60,
        env=minimal_env(),
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if out.returncode or len(out.stdout) > 24_000_000:
        raise RuntimeError("read-only parser unavailable")
    result = parse_json(out.stdout.decode())
    for job, rows in zip(requests, result, strict=True):
        check(len(rows) == len({r["code"] for r in rows}), "duplicate variant")
        for row in rows:
            check(
                row["line"] in job["lines"]
                and row["text"] != row["replacement"]
                and job["source"] != row["code"],
                "unchanged token",
            )
    return result


def sample(rows, cap=CAP):
    rank = sorted(rows, key=lambda p: digest(["alteration", p["code"]]))
    used = {}
    chosen = []
    while rank and len(chosen) < cap:
        i = min(range(len(rank)), key=lambda j: used.get(rank[j]["kind"], 0))
        item = rank.pop(i)
        chosen.append(item)
        used[item["kind"]] = used.get(item["kind"], 0) + 1
    return chosen
