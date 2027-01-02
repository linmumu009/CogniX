"""Preregistered blocks. No scores or private answers belong in a model request."""
from dataclasses import dataclass
from pathlib import Path
import random

from discovery.record import digest, encode, load
from engineering.bridge import safe
from fieldtrial.contract import HERE as OLD, MODELS, check, T

HERE = Path(__file__).resolve().parent
BATCH = HERE / "batch"
LIVE = HERE.parent / "runs" / "actiontrial-01"
CAP = 464
SEED = 270102464
WORKERS = 3
# All first investigations with at least one out-of-domain input in the closed batch.
OPENINGS = {
    "0a7380770420d0f35b8aff1feee103a9": "h4",
    "781b59ff7241525d53a11348f356927c": "h5",
    "27f5a8202c2e4ee16bd0701226235693": "h5",
    "8ed12035fada1ccee0d0b4beacf3295e": "h6",
}
KINDS = {"a": ["DF", "DR", "LF", "LR"], "b": ["U", "E", "S"], "h": ["U", "E"]}
PER_GROUP = {"k": 1, "a": 8, "b": 8, "h": 4}


def ident(*args):
    return digest([SEED, *args])[:32]


def schedule():
    """One independent ordering in each round. Never select a deployment on main-task results."""
    rng = random.Random(SEED)
    out = []
    for rep in range(3):
        block = []
        for model in MODELS:

            def group(task, arms, opening=""):
                gid = ident(rep, model, task, opening, arms if not rep else None)
                order = list(arms)
                rng.shuffle(order)
                block.append(
                    dict(
                        id=gid,
                        task=task,
                        rep=rep,
                        model=model,
                        opening=opening,
                        rows=[dict(id=ident(gid, a), arm=a) for a in order],
                    )
                )

            if not rep:
                for i in (1, 2, 3):
                    for effort in ["default", "none", "low"] if i != 3 else ["default", "none"]:
                        group("k" + str(i), [effort])
                continue
            for prefix in ("a", "b"):
                for i in range(1, 7):
                    group(prefix + str(i), KINDS[prefix])
            for opening, task in OPENINGS.items():
                group(task, KINDS["h"], opening)
        rng.shuffle(block)
        if rep == 0:
            for i, m in enumerate(MODELS):
                j = next(
                    j
                    for j, g in enumerate(block)
                    if g["model"] == m and g["rows"][0]["arm"] == "default"
                )
                block[i], block[j] = block[j], block[i]
        out.extend(block)
    ids = [x["id"] for g in out for x in [g, *g["rows"]]]
    check(len(set(ids)) == len(ids) and len(out) == 80, "schedule collision")
    check(sum(PER_GROUP[g["task"][0]] for g in out) == CAP, "unfunded schedule")
    return out


@dataclass(frozen=True)
class Case:
    task: str
    public: dict
    tools: dict
    schema: dict
    historical: dict | None = None


def previous():
    old = OLD / "batch"
    errors = {
        v["where"]: "h" + v["task"][1:]
        for v in load(old / "inputs.json")["queries"]
        if v["first"] and not v["domain"]
    }
    check(errors == OPENINGS, "historical inclusion changed")
    picked = {}
    for group in load(old / "records.json")["records"]:
        uid = group["id"]
        if uid in OPENINGS:
            path = group["shared"]
            [event] = path["events"]
            [c] = path["calls"]
            check(
                event["assistant"] == c["reply"]["data"]
                and T - c["reply"]["output"] == path["remaining"]
                and event["kind"] == "read",
                "old opening drift",
            )
            picked[uid] = dict(
                assistant=event["assistant"],
                remaining=path["remaining"],
                receipts=event["receipts"],
                version=event["version"],
                reference=event["reference"],
            )
    check(set(picked) == set(OPENINGS), "missing historical question")
    return picked


def bank(calibration_only=False):
    cases = {}
    for panel, base, n in [
        ("k", OLD / "anchor", 3),
        ("a", HERE / "work", 6),
        ("b", HERE / "inquiry", 6),
        ("h", OLD / "investigation", 6),
    ]:
        if calibration_only and panel != "k":
            continue
        data = load(base / "public.json")
        probe = panel in "bh"
        readers = load(base / "tools.json") if probe else {}
        schemas = load(base / "schema.json") if panel == "b" else {}
        for i in range(4 if panel == "h" else 1, n + 1):
            task = panel + str(i)
            key = ("b" if panel == "h" else panel) + str(i)
            fields = {"public", "goal", "files"} | ({"input", "sources", "api"} if probe else set())
            p = {k: data[key][k] for k in fields}
            check(
                safe(p)
                and len(encode(p)) <= 28000
                and set(p["files"]) == {"target.js"}
                and len(p["public"]) >= 2,
                "public scope " + task,
            )
            tools = readers.get(key, {})
            schema = schemas.get(key, {})
            if probe:
                check(
                    set(tools) == set(p["sources"]) and tools and "candidate" not in tools,
                    "reader scope " + task,
                )
            if panel == "b":
                check(
                    schema["type"] == "object"
                    and schema["additionalProperties"] is False
                    and set(schema["required"]) <= set(schema["properties"])
                    and safe(schema),
                    "invalid signature " + task,
                )
            cases[task] = Case(task, p, tools, schema)
    if not calibration_only:
        for uid, opening in previous().items():
            case = cases[OPENINGS[uid]]
            cases[uid] = Case(case.task, case.public, case.tools, {}, opening)
    return cases


def active(g, gate):
    """Omit a whole unverified contrast. Do not replace it with two more defaults."""
    if not g["task"].startswith("a") or gate[g["model"]]["alternate"]:
        return g["rows"]
    return [r for r in g["rows"] if r["arm"].startswith("D")]


def mode(g, arm, gate):
    if g["rep"] == 0:
        return arm
    config = gate[g["model"]]
    if g["task"].startswith("a"):
        return config["alternate"] if arm.startswith("L") else "default"
    return config["investigation"]
